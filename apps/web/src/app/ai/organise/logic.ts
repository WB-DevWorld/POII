// ADR-0021 §10: pure helpers for the organising page (/ai/organise), unit-tested in test/ai-organise.test.ts. The page
// previews one organising request of one source ("Ask every time"), or approves and starts a run of it ("Ask once": an
// approval for this run only, or one for this source naming organising; or under an approval in force that names
// organising), and follows the run (`GET /v1/jobs/:id`) to its end. A run of a list (a folder, a project, a saved view or
// an import batch, `?from=`) is approved for that run or started under a standing approval.
// Only types come from @poii/contracts, so the client components that use these never load the contracts' schemas.
import type {
  AiOrganiseReply, AiOrganiseScope, AiProvider, AiTier, BrowseView, JobView, OrganiseRunEstimate, OrganiseRunFrom, OrganiseRunResult,
  OrganiseRunRequestResult,
} from '@poii/contracts';
import { expiresAtFor, expiryChoices, parseCeiling, type ExpiryHours } from '../../../lib/ai-consent';
import { formatUsd, providerLabel, tierLabel } from '../../../lib/ai-spending';
import { formatTime } from '../../../lib/format';
import { aiOrganiseScopeTerms, browseViewTerms, labelOf, organiseRunStopTerms } from '../../../lib/labels';
import { API_LONG_TIMEOUT_MS } from '../../../lib/timeouts';
import { aiSentHref } from '../logic';

/** The page's address. */
export const ORGANISE_PAGE = '/ai/organise';

/**
 * The page with its query: `source` or `from` (a list, see `parseFrom`), `mode`, `preview`, `provider`, `tier`, `scope`,
 * `part`, or `run`.
 */
export function organiseHref(params: Record<string, string | number | undefined> = {}, hash = ''): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== '') search.set(key, String(value));
  const text = search.toString();
  return `${ORGANISE_PAGE}${text ? `?${text}` : ''}${hash ? `#${hash}` : ''}`;
}

/** The scopes, the usual first (ADR-0021 §3). */
export const ORGANISE_SCOPES: AiOrganiseScope[] = ['new', 'all'];

/** "Only what is new" or "Everything again". */
export const scopeLabel = (scope: string): string => labelOf(aiOrganiseScopeTerms, scope);

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** True for an id as the API makes them; anything else never reaches the API. */
export const isId = (value: string | undefined): value is string => !!value && ID.test(value);

/**
 * ADR-0021 §9: a run's list named in the address (`?from=`), fixed by the API when the run starts: `folder:<id>` (the
 * folder and every folder below it), `project:<id>`, `view:<code>` (a saved view; `unfiled` is "Not in a folder yet") or
 * `import_batch:<id>` (the items it brought in). Anything else is null, so it never reaches the API.
 */
export function parseFrom(value: string | undefined): OrganiseRunFrom | null {
  const m = /^(folder|project|import_batch|view):(.+)$/.exec(value ?? '');
  if (!m) return null;
  const kind = m[1] as 'folder' | 'project' | 'import_batch' | 'view';
  const rest = m[2]!;
  if (kind === 'view') return Object.hasOwn(browseViewTerms, rest) ? { kind, view: rest as BrowseView } : null;
  return isId(rest) ? { kind, id: rest.toLowerCase() } : null;
}

/** The `from` of the address and of the run form, as `parseFrom` reads it. */
export const fromParam = (from: OrganiseRunFrom): string => (from.kind === 'view' ? `view:${from.view}` : `${from.kind}:${from.id}`);

/**
 * A run's list in words, for its approval (ADR-0021 §8, §9): "12 sources in this run; 2 marked never send to AI, left
 * out; 3 with nothing new, left out; 40 more than one run takes, for a later run".
 */
export function listWords(estimate: Pick<OrganiseRunEstimate, 'sourceIds' | 'neverSend' | 'nothingNew' | 'remaining'>): string {
  return [
    `${plural(estimate.sourceIds.length, 'source')} in this run`,
    ...(estimate.neverSend ? [`${estimate.neverSend} marked never send to AI, left out`] : []),
    ...(estimate.nothingNew ? [`${estimate.nothingNew} with nothing new, left out`] : []),
    ...(estimate.remaining ? [`${estimate.remaining} more than one run takes, for a later run`] : []),
  ].join('; ');
}

const isProvider = (value: string): value is AiProvider => value === 'anthropic' || value === 'openai';
const isTier = (value: string): value is AiTier => value === 'small' || value === 'mid' || value === 'top';
const isScope = (value: string): value is AiOrganiseScope => value === 'new' || value === 'all';

/** A provider, tier and scope from the page's query, each only when it is one the API knows. */
export function choiceOf(query: { provider?: string; tier?: string; scope?: string }): { provider?: AiProvider; tier?: AiTier; scope?: AiOrganiseScope } {
  return {
    ...(query.provider && isProvider(query.provider) ? { provider: query.provider } : {}),
    ...(query.tier && isTier(query.tier) ? { tier: query.tier } : {}),
    ...(query.scope && isScope(query.scope) ? { scope: query.scope } : {}),
  };
}

const field = (fd: FormData, name: string): string => {
  const value = fd.get(name);
  return typeof value === 'string' ? value.trim() : '';
};

export type OrganisePreviewBody = {
  sourceId: string;
  task: 'organise';
  provider?: AiProvider;
  tier?: AiTier;
  scope?: AiOrganiseScope;
  part?: number;
};

/**
 * Reads the "Ask every time" form: the source, and optionally the provider, the model, what to send and the part (the
 * API takes the default provider, organising's own tier, only what is new and part 1).
 */
export function parseOrganisePreviewForm(fd: FormData): { ok: true; body: OrganisePreviewBody } | { ok: false; message: string } {
  const sourceId = field(fd, 'sourceId');
  if (!isId(sourceId)) return { ok: false, message: 'The source is missing. Open the page from the source again.' };
  const body: OrganisePreviewBody = { sourceId, task: 'organise' };
  const provider = field(fd, 'provider');
  if (provider) {
    if (!isProvider(provider)) return { ok: false, message: 'Choose a configured provider.' };
    body.provider = provider;
  }
  const tier = field(fd, 'tier');
  if (tier) {
    if (!isTier(tier)) return { ok: false, message: 'Choose Quick, Standard or Most capable.' };
    body.tier = tier;
  }
  const scope = field(fd, 'scope');
  if (scope) {
    if (!isScope(scope)) return { ok: false, message: 'Choose what to send: only what is new, or everything again.' };
    body.scope = scope;
  }
  const part = field(fd, 'part');
  if (part) {
    if (!/^\d{1,5}$/.test(part) || Number(part) < 1) return { ok: false, message: 'Give the part as a whole number from 1, or leave it empty for the first.' };
    body.part = Number(part);
  }
  return { ok: true, body };
}

/** The body of `POST /v1/ai/organise/runs` (OrganiseRunRequest) for one source or for a list, as this page sends it. */
export type RunStartBody = {
  sources?: [string];
  from?: OrganiseRunFrom;
  provider: AiProvider;
  tier: AiTier;
  scope: AiOrganiseScope;
  ceilingUsd?: number;
  expiresAt?: string;
  consentId?: string;
};

/**
 * What "Ask once" approves for one source (ADR-0021 §8): `run`, an approval of this run only, which ends with it (the
 * usual); or `source`, an approval of this source naming organising, which ends after its time (24 hours unless
 * chosen) or when withdrawn, so later runs of this source start under it without asking again. A list is always `run`.
 */
export type OnceApproval = 'run' | 'source';

/** The kind of approval in the address (`?approval=`): only `run` or `source`. */
export const approvalOf = (value: string | undefined): OnceApproval | undefined => (value === 'run' || value === 'source' ? value : undefined);

/**
 * The run form: approve this run and start it (`approve`), approve this source for organising and start a run under that
 * approval (`source`), or start it under an approval in force that names organising (`consent`). Of one source
 * (`sourceId`) or of a list (`from`); `source` only of one source.
 */
export type RunStartForm = { intent: 'approve' | 'consent' | 'source'; key: string; sourceId?: string; from?: OrganiseRunFrom; body: RunStartBody };

/**
 * Reads the run form. All: the source or the list, the provider, the model, what to send and the form's Idempotency-Key (one per
 * drawing of the form: pressing twice starts one run). `approve`: the run's own spending limit (empty: the run's upper
 * estimate when it starts, the API's default) and when its approval ends (the default, 24 hours, is the API's).
 * `consent`: the approval it starts under. `source`: nothing more here; the approval's own limit and end are the grant's
 * (lib/ai-consent.ts parseGrantForm), and the action names the approval it gave.
 */
export function parseRunStartForm(
  fd: FormData,
  limits: { expiryHours: ExpiryHours; maxCeilingUsd: number },
  now: Date,
): { ok: true; form: RunStartForm } | { ok: false; message: string } {
  const intent = field(fd, 'intent');
  if (intent !== 'approve' && intent !== 'consent' && intent !== 'source') return { ok: false, message: 'Reload the page and try again.' };
  const key = field(fd, 'runKey');
  if (!/^[A-Za-z0-9-]{8,100}$/.test(key)) return { ok: false, message: 'Reload the page and try again.' };
  const sourceId = field(fd, 'sourceId');
  // A source named wins over a list; a list that is not one is no list.
  const from = sourceId ? null : parseFrom(field(fd, 'from'));
  if (!isId(sourceId) && !from) return { ok: false, message: 'The source is missing. Open the page from the source again.' };
  const provider = field(fd, 'provider');
  if (!isProvider(provider)) return { ok: false, message: 'Choose Anthropic or OpenAI.' };
  const tier = field(fd, 'tier');
  if (!isTier(tier)) return { ok: false, message: 'Choose Quick, Standard or Most capable.' };
  const scope = field(fd, 'scope') || 'new';
  if (!isScope(scope)) return { ok: false, message: 'Choose what to send: only what is new, or everything again.' };
  const subject = from ? { from } : { sourceId };
  const body: RunStartBody = { ...(from ? { from } : { sources: [sourceId] as [string] }), provider, tier, scope };
  if (intent === 'source') {
    // An approval of one source never covers a list (ADR-0021 §8).
    if (from) return { ok: false, message: 'An approval for one source cannot start a run of a list. Approve this run instead.' };
    return { ok: true, form: { intent, key, ...subject, body } };
  }
  if (intent === 'consent') {
    const consentId = field(fd, 'consentId');
    if (!isId(consentId)) return { ok: false, message: 'The approval is missing. Reload the page.' };
    body.consentId = consentId;
    return { ok: true, form: { intent, key, ...subject, body } };
  }
  const ceiling = parseCeiling(field(fd, 'ceiling'), limits.maxCeilingUsd);
  if (!ceiling.ok) return { ok: false, message: ceiling.message.replace('or leave it empty for none', 'or leave it empty for the run’s estimate') };
  if (ceiling.ceilingUsd !== null) body.ceilingUsd = ceiling.ceilingUsd;
  const hours = Number(field(fd, 'expiry') || limits.expiryHours.once.default);
  if (!expiryChoices('once', limits.expiryHours).some(c => c.hours === hours)) return { ok: false, message: 'Choose when the approval ends.' };
  const expiresAt = expiresAtFor('once', hours, limits.expiryHours, now);
  if (expiresAt) body.expiresAt = expiresAt;
  return { ok: true, form: { intent, key, ...subject, body } };
}

/**
 * After one part was sent asking every time: what to prepare next, or null when this source has nothing more to send.
 * Under "Only what is new" a covered part drops out, so the rest is part 1 again (failed passages stay new and come
 * with it); a part that covered nothing is passed over. Under "Everything again" the parts go in order.
 */
export function nextPart(reply: Pick<AiOrganiseReply, 'scope' | 'part' | 'parts' | 'covered'>): { scope: AiOrganiseScope; part: number } | null {
  if (reply.scope === 'all') return reply.part < reply.parts ? { scope: 'all', part: reply.part + 1 } : null;
  if (reply.covered > 0) return reply.parts > 1 ? { scope: 'new', part: 1 } : null;
  return reply.part < reply.parts ? { scope: 'new', part: reply.part + 1 } : null;
}

/** How many items of an answer POII's checks left out, all reasons together. */
export const droppedCount = (dropped: Partial<Record<string, number>>): number =>
  Object.values(dropped).reduce<number>((n, v) => n + (v ?? 0), 0);

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "2 suggestions wait for a person; 1 item of the answer left out by POII's checks; 3 passages organised". */
export function replyWords(reply: Pick<AiOrganiseReply, 'suggestions' | 'dropped' | 'covered'>): string {
  const stored = reply.suggestions.length;
  const dropped = droppedCount(reply.dropped);
  return [
    stored ? `${plural(stored, 'suggestion')} wait${stored === 1 ? 's' : ''} for a person to confirm or reject ${stored === 1 ? 'it' : 'them'}` : 'No suggestions',
    ...(dropped ? [`${plural(dropped, 'item')} of the answer left out by POII’s checks`] : []),
    `${plural(reply.covered, 'passage')} organised`,
  ].join('; ');
}

// ----- a run ------------------------------------------------------------------------------------------------------------

/** Where a run is: waiting for the job runner, going, stopping (a person pressed Stop), or ended. */
export type RunPhase = 'queued' | 'running' | 'stopping' | 'ended';

export function runPhase(job: Pick<JobView, 'status' | 'cancelRequested'>): RunPhase {
  if (job.status === 'succeeded' || job.status === 'failed' || job.status === 'cancelled') return 'ended';
  if (job.cancelRequested) return 'stopping';
  return job.status === 'queued' ? 'queued' : 'running';
}

/** The run's result as the job keeps it (null before the job first saves it, or for a job of another kind). */
export function runResultOf(job: Pick<JobView, 'result'>): OrganiseRunResult | null {
  const result = job.result as Partial<OrganiseRunResult> | null;
  return result && result.v === 1 && Array.isArray(result.sources) && typeof result.costUsd === 'number' ? (result as OrganiseRunResult) : null;
}

/** "1 of 3 sources done": every source no longer waiting. */
export function runProgressWords(result: Pick<OrganiseRunResult, 'sources'>): string {
  const done = result.sources.filter(s => s.outcome !== 'not_sent').length;
  return `${done} of ${plural(result.sources.length, 'source')} done`;
}

/**
 * Why the run ended, in words, with the limit it met: "Today's limit with Anthropic was reached. ...". ADR-0022: a cap
 * that was the person's own daily limit (`stopDetails.scope` `person`) says so, and a run stopped because the person who
 * started it may no longer use AI (403, `stopDetails.code`) says that instead of the general words.
 */
export function stopWords(result: Pick<OrganiseRunResult, 'stop' | 'stopDetails' | 'provider'>): string | null {
  if (!result.stop) return null;
  const meaning = organiseRunStopTerms[result.stop]?.meaning ?? '';
  const details = result.stopDetails ?? {};
  if (result.stop === 'cap_reached') {
    const resets = typeof details.resetsAt === 'string' ? ` It starts again ${formatTime(details.resetsAt)}.` : '';
    if (details.scope === 'person') {
      return `Your own daily limit with ${providerLabel(result.provider)} was reached (the owner sets it for you on People). Sources not reached were not sent.${resets}`;
    }
    const period = details.period === 'daily' ? 'today’s' : details.period === 'monthly' ? 'this month’s' : 'the';
    return `${period[0]!.toUpperCase()}${period.slice(1)} limit with ${providerLabel(result.provider)} was reached. Sources not reached were not sent.${resets}`;
  }
  if (result.stop === 'ceiling' && typeof details.ceilingUsd === 'number') {
    return `The run reached its approval’s own limit of ${formatUsd(details.ceilingUsd)}. Sources not reached were not sent.`;
  }
  if (result.stop === 'unavailable' && (details.code === 'role_not_allowed' || details.code === 'authority_required')) {
    return details.capability === 'ai_top_tier'
      ? 'The person who started the run may no longer choose Most capable, so nothing more was sent. Sources not reached were not sent.'
      : 'The person who started the run may no longer use AI (the owner took the AI allowance away, or they left), so nothing more was sent. ' +
        'Sources not reached were not sent.';
  }
  return meaning;
}

/**
 * "What was sent" for one request of a run (ADR-0019 §6), at its own address (ADR-0023 §5), or null: an earlier answer
 * used again sent nothing, and the page it would open says so (its own request is linked from where it was first made).
 */
export function sentHref(request: Pick<OrganiseRunRequestResult, 'status' | 'previewId'>): string | null {
  if (request.status === 'reused') return null;
  return aiSentHref(request.previewId);
}

/** One request of a run in words: "Part 1: Sent, 2 suggestions, $0.0012". */
export function requestWords(request: Pick<OrganiseRunRequestResult, 'part' | 'status' | 'suggestions' | 'dropped' | 'costUsd'>): string {
  const how = request.status === 'reused' ? 'used an earlier answer' : request.status === 'sent_before' ? 'sent before a restart' : 'sent';
  const dropped = droppedCount(request.dropped);
  return [
    `Part ${request.part}: ${how}`,
    plural(request.suggestions, 'suggestion'),
    ...(dropped ? [`${dropped} left out by POII’s checks`] : []),
    formatUsd(request.costUsd),
  ].join(', ');
}

/**
 * ADR-0023 §6: a row leads with the title, never with an id. A run's sources are named by their titles as far as the
 * page reads them; beyond that by their place on the run's list ("Source 21 of 40"), each still linked.
 */
export const RUN_TITLES_READ = 20;
export const runSourceName = (title: string | undefined, index: number, total: number): string =>
  title ?? `Source ${index + 1} of ${total}`;

/**
 * ADR-0023 §3: the state tag of a source's outcome in a run, always beside its word (ADR-0014 §5): done (sent, or an
 * earlier answer used) as held; a failure as waiting for attention; nothing new, never send and not sent as plain.
 */
export function outcomeTone(outcome: string): 'held' | 'waiting' | 'plain' {
  if (outcome === 'sent' || outcome === 'reused') return 'held';
  return outcome === 'failed' ? 'waiting' : 'plain';
}

/** "Quick (claude-haiku-5-5) with Anthropic". */
export const modelWords = (provider: string, tier: string, model: string): string => `${tierLabel(tier)} (${model}) with ${providerLabel(provider)}`;

/**
 * Plain words for the refusals this page can meet; null when the API's own message is enough. ADR-0022: a `cap_reached`
 * whose `scope` is `person` is the approver's own daily limit, not the workspace's.
 */
export function explainOrganiseCode(code: string, scope?: 'workspace' | 'person' | null): string | null {
  if (code === 'cap_reached' && scope === 'person') {
    return 'Your own daily limit with this provider is reached, or this request would go over it. The owner sets it for you on People. ' +
      'Nothing was sent. It starts again at midnight UTC. Labelling and filing by hand keep working.';
  }
  switch (code) {
    case 'nothing_new':
      return 'Nothing new to organise: every passage of this source was organised before, or it has no text yet. Nothing was sent. ' +
        'Choose “Everything again” to send it all again.';
    case 'invalid_part':
      return 'That part does not exist now: what is still new fits in fewer parts. Prepare the first part again. Nothing was sent.';
    case 'ai_disabled':
      return 'AI is off on this POII instance. Nothing was sent. Labelling and filing by hand work as usual.';
    case 'ai_not_allowed':
      return 'This source is marked never send to AI, so nothing from it is ever sent, whatever an approval says. Nothing was sent. ' +
        'Labelling and filing by hand work as usual.';
    case 'cap_reached':
      return "This provider's daily or monthly spending limit is reached, or this request would go over it. Nothing was sent. " +
        'Labelling and filing by hand keep working.';
    case 'preview_expired':
      return 'This preview has expired. Prepare a new one; nothing was sent.';
    case 'preview_used':
      return 'This preview was already sent once. Prepare a new one to send again.';
    case 'preview_stale':
      return 'Something in the source, its labels, projects or folders, the provider settings or the prices changed since the preview. ' +
        'Prepare a new one; nothing was sent.';
    case 'provider_unavailable':
      return 'That provider is not set up on this POII instance. Nothing was sent.';
    case 'tier_unavailable':
      return 'That model is not set up for this provider on this POII instance, so nothing was sent and no other model was used. ' +
        'Choose another model or provider.';
    case 'consent_required':
      return 'Your approval is no longer in force (it ended, expired or was withdrawn), so the run was not started. Approve this run instead.';
    case 'consent_out_of_scope':
      return 'Your approval does not cover this run (another provider or model, organising not named, or the prices changed), so it was ' +
        'not started. Approve this run instead.';
    case 'invalid_expiry':
      return 'That end is not allowed: an approval of a run lasts at most 30 days. Nothing was approved or started.';
    case 'role_not_allowed':
    case 'authority_required':
      return 'Only someone who may use AI starts a run (the owner, or an approver the owner allowed AI), and only someone allowed it ' +
        'chooses Most capable. Nothing was started. Ask every time instead: you can still prepare a preview.';
    case 'reuse_unavailable':
      return 'The stored answer is no longer held. Nothing was sent. Run again sends the text to the provider instead.';
    case 'conflict':
      return 'This run was already started from this form. Reload the page to start another.';
    case 'api_timeout':
      return `No answer came within ${API_LONG_TIMEOUT_MS / 1000} seconds. POII keeps waiting for it: the suggestions it makes are saved ` +
        'and wait for a person, and the cost is recorded either way. This preview cannot be sent again.';
    default:
      return null;
  }
}

// ----- what a request or a run would send ---------------------------------------------------------------------------

type Names = { labels: number; projects: number; folders: number };
const namesWords = (n: Names): string => {
  const parts = [plural(n.labels, 'label'), plural(n.projects, 'project'), plural(n.folders, 'folder')];
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
};
const namesTotal = (n: Names): number => n.labels + n.projects + n.folders;

/**
 * ADR-0021 §4, §5: the names a request may use, in words: "12 labels, 2 projects and 3 folders", then what POII's limits
 * left out (the most used are kept) and what is withheld because it belongs to material marked never send to AI.
 */
export function vocabularyWords(vocabulary: { sent: Names; leftOut: Names; withheld: Names }): string[] {
  return [
    namesWords(vocabulary.sent),
    ...(namesTotal(vocabulary.leftOut) ? [`${namesWords(vocabulary.leftOut)} left out by POII’s limits (the most used are kept)`] : []),
    ...(namesTotal(vocabulary.withheld) ? [`${namesWords(vocabulary.withheld)} withheld: they belong to material marked never send to AI`] : []),
  ];
}

/**
 * ADR-0021 §3, §4: the passages of a preview in words: "3 passages in this part, of 7 to send; 4 organised before, left
 * out; 1 too long for one request, left out".
 */
export function passagesWords(passages: { total: number; covered: number; tooLong: number; toSend: number; inThisPart: number }): string {
  return [
    `${plural(passages.inThisPart, 'passage')} in this part, of ${passages.toSend} to send`,
    ...(passages.covered ? [`${passages.covered} organised before, left out`] : []),
    ...(passages.tooLong ? [`${passages.tooLong} too long for one request, left out`] : []),
  ].join('; ');
}

/** The run's state for its heading: waiting, organising, stopping, or why it ended. */
export function runStateWords(job: Pick<JobView, 'status' | 'cancelRequested'>, result: Pick<OrganiseRunResult, 'stop'> | null): string {
  switch (runPhase(job)) {
    case 'queued':
      return 'Waiting to start';
    case 'running':
      return 'Organising';
    case 'stopping':
      return 'Stopping: the request on its way finishes and is counted; nothing more is sent';
    case 'ended':
      if (result?.stop) return labelOf(organiseRunStopTerms, result.stop);
      if (job.status === 'cancelled') return 'Cancelled before it started: nothing was sent';
      return job.status === 'failed' ? 'Ended with an error' : 'Ended';
  }
}

/** True while Stop still does something: the run waits or goes, and nobody pressed Stop yet. */
export const mayStop = (job: Pick<JobView, 'status' | 'cancelRequested'>): boolean => {
  const phase = runPhase(job);
  return phase === 'queued' || phase === 'running';
};
