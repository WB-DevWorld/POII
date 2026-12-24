// ADR-0020 §9, the Ask POII screens: pure helpers for /ask, the chat page, a turn's preview and what was sent
// (unit-tested in test/ai-ask.test.ts). Which ways of answering a person may choose and which one a form starts with,
// the approval that covers a chat, reading the forms, the addresses of the pages, and the plain words for a turn: where
// POII looked, why there is no answer, what a citation names. Only types come from @poii/contracts, so the client
// component that uses it never loads the contracts' schemas; the limits are handed in by the pages and actions.
//
// An answer is shown, never recorded as a record; a proposal becomes a candidate only when a person presses; nothing
// here confirms or approves a record. An "approval" is ADR-0019's: to send and to spend, never a record's approval.
import type {
  AiConsentView, AiProvider, AiReplyCost, AiTier, AiUsageResponse, ChatCitationLabel, ChatCitationView, ChatMode, ChatScopeKind,
  ChatTurnCounts, ChatTurnItemView, ChatTurnPreviewResponse, ChatTurnView, ReadingBlock,
} from '@poii/contracts';
import { formatUsd } from './ai-spending';
import { formatDay, modelName } from './format';
import { expiresAtFor, expiryChoices, parseCeiling, type ExpiryHours } from './ai-consent';
import { AI_TIERS, leftOf, providerLabel, tierLabel } from './ai-spending';
import { placeSuffix } from './file-parts';
import { readerPassageHref } from './offsets';

/** ADR-0020 §1 (default, owner to confirm): the longest message. The contract's CHAT_MESSAGE_MAX_CHARS, repeated here so the client field needs no schema. */
export const ASK_MESSAGE_MAX = 4000;
/** ADR-0020 §2: the longest passage "Ask about this passage" pins (CHAT_PINNED_MAX_CHARS). */
export const ASK_PINNED_MAX = 4000;
/** ADR-0020 §6: how long a form post waits for the answer before the page shows "Waiting for the answer". */
export const ASK_WAIT_MS = 20_000;
/** How often the form post looks at the turn while it waits. */
export const ASK_POLL_MS = 500;
/** ADR-0020 §7: the task's own tier, which a chat started without AI gets the first time it is sent with AI. */
export const ASK_DEFAULT_TIER: AiTier = 'mid';
/** How many turns a chat page shows: the API's own page (`GET /v1/chats/:id?limit=`), newest first. */
export const CHAT_PAGE_TURNS = 10;

/**
 * How POII answers the next question (ADR-0019 §1 for a chat, ADR-0020 §7):
 * - `consent`: under an approval in force that covers the chat (Ask once for this chat, or a standing approval naming Ask POII);
 * - `approve`: approve once for this chat now, then send under it;
 * - `every_request`: the turn's preview first, showing exactly what would be sent; nothing goes until Send;
 * - `without_ai`: POII answers with what it finds, labelled, at no cost ("Find only, no AI").
 */
export type AskHow = 'consent' | 'approve' | 'every_request' | 'without_ai';
export const ASK_HOWS: readonly AskHow[] = ['consent', 'approve', 'every_request', 'without_ai'];

export type HowChoice = { how: AskHow; label: string; meaning: string };

/** What decides the choices: whether AI is on, whether this person may spend on it and approve, and the chat's own state. */
export type HowContext = {
  /** AI is on in this POII (`MeResponse.aiEnabled`). */
  aiOn: boolean;
  /** The person holds `ai_execute`. */
  mayUseAi: boolean;
  /** The person may give an approval to ask once (`AiConsentsResponse.canGrant`). */
  canGrant: boolean;
  /** The chat may send to AI: the person's own never-send flag allows it and its one source still exists. */
  chatMaySendAi: boolean;
  /** The approval in force that covers the chat's provider and model, if any. */
  consent: Pick<AiConsentView, 'id' | 'mode'> | null;
  /** A new chat (/ask): ADR-0020 §7, "a new chat starts here" in Ask once. */
  starting: boolean;
};

/** The ways a person may choose, in the order the form lists them. “Find only, no AI” is always one of them. */
export function howChoices(c: HowContext): AskHow[] {
  const ai = c.aiOn && c.mayUseAi && c.chatMaySendAi;
  const out: AskHow[] = [];
  if (ai && c.consent) out.push('consent');
  if (ai && c.canGrant) out.push('approve');
  if (ai) out.push('every_request');
  out.push('without_ai');
  return out;
}

/**
 * The way a form starts with: an approval in force first; a new chat starts in Ask once (ADR-0020 §7); a chat whose
 * approval has ended asks every time (ADR-0019 §1); without AI, “Find only, no AI”. `asked` (a choice the person made,
 * kept in the address) wins when it is offered.
 */
export function startingHow(c: HowContext, asked?: string): AskHow {
  const choices = howChoices(c);
  if (asked && (choices as string[]).includes(asked)) return asked as AskHow;
  if (choices.includes('consent')) return 'consent';
  if (c.starting && choices.includes('approve')) return 'approve';
  if (choices.includes('every_request')) return 'every_request';
  return 'without_ai';
}

/**
 * The task a chat sends with, by its mode (ADR-0024 §1): `ask` for "From my records", `work` for "Work with a model". An
 * approval covers a chat only when it names the chat's task.
 */
export type ChatTask = 'ask' | 'work';
export const taskOfMode = (mode: ChatMode): ChatTask => (mode === 'model' ? 'work' : 'ask');

/**
 * The words of each way, for the radio buttons of the mode line. In "Work with a model" (ADR-0024 §3) asking once and
 * asking every time both open "Check before it is sent" first: once, to approve for the chat what the model may read and
 * its limits; every time, to see each step before it goes.
 */
export function howChoice(how: AskHow, consentMode?: 'once' | 'standing', mode: ChatMode = 'records'): HowChoice {
  if (mode === 'model') {
    switch (how) {
      case 'consent':
        return consentMode === 'standing'
          ? { how, label: 'Under your standing approval', meaning: 'POII sends what the model asks to read from what you allow, without asking again, within your standing approval. Every read is listed.' }
          : { how, label: 'Under your approval for this chat', meaning: 'POII sends what the model asks to read from what you allow, without asking again until the approval ends. Every read is listed.' };
      case 'approve':
        return {
          how,
          label: 'Ask once: approve for this chat',
          meaning: 'POII first shows what the model may read, what is sent now and the limits. You approve once; then POII sends what the model asks to read from what you allow without asking each time.',
        };
      case 'every_request':
        return { how, label: 'Ask every time', meaning: 'POII shows exactly what it would send before every step, and sends nothing until you choose.' };
      default:
        break;
    }
  }
  switch (how) {
    case 'consent':
      return consentMode === 'standing'
        ? { how, label: 'Under your standing approval', meaning: 'POII sends without asking again, within your standing approval. Each answer shows what was sent and its cost.' }
        : { how, label: 'Under your approval for this chat', meaning: 'POII sends without asking again until the approval ends. Each answer shows what was sent and its cost.' };
    case 'approve':
      return {
        how,
        label: 'Ask once: approve for this chat',
        meaning: 'You approve once for this chat, within its own spending limit. POII then sends each question without asking again until the approval ends.',
      };
    case 'every_request':
      return { how, label: 'Ask every time', meaning: 'POII shows exactly what it would send, and its cost, and sends nothing until you press Send.' };
    case 'without_ai':
      return { how, label: 'Find only, no AI', meaning: 'POII lists what it finds, labelled, at no cost. Nothing is sent to an AI provider.' };
  }
}

/**
 * ADR-0019 §2 and ADR-0020 §7: the approvals `actorId` gave that are in force and may cover `chatId`: Ask once for this
 * chat, and standing approvals for the whole workspace that name Ask POII. Another person's approval never covers
 * anyone else's request.
 */
export function consentsForChat(consents: readonly AiConsentView[], actorId: string, chatId: string, task: ChatTask = 'ask'): AiConsentView[] {
  return consents.filter(c =>
    c.state === 'in_force' && c.grantedByActorId === actorId && c.tasks.some(t => t.task === task)
    && ((c.mode === 'once' && c.subject.kind === 'chat' && c.subject.id === chatId) || (c.mode === 'standing' && c.subject.kind === 'workspace')));
}

/** Whether an approval covers Ask POII at this provider and model: its provider, the task at that tier, and not waiting to be renewed. */
export function consentCovers(
  c: Pick<AiConsentView, 'provider' | 'tasks' | 'needsRenewal'>, provider: string | null, tier: AiTier | null, task: ChatTask = 'ask',
): boolean {
  return !!provider && !!tier && c.provider === provider && c.tasks.some(t => t.task === task && t.tier === tier) && !c.needsRenewal;
}

/** The approval that covers sending the chat at its provider and model: the chat's own first, then a standing one. */
export function coveringConsent(consents: readonly AiConsentView[], provider: string | null, tier: AiTier | null, task: ChatTask = 'ask'): AiConsentView | null {
  const covers = (c: AiConsentView) => consentCovers(c, provider, tier, task);
  return consents.find(c => c.mode === 'once' && covers(c)) ?? consents.find(c => c.mode === 'standing' && covers(c)) ?? null;
}

/**
 * /ask: whether the approval a new chat's form names (`consentId`) is one of `actorId`'s standing approvals in force that
 * covers the provider and model the form sends with. The model can change in the form without JavaScript, so the
 * action asks this before it makes the chat: a send it would refuse never leaves an empty chat behind.
 */
export function coversNewChat(
  consents: readonly AiConsentView[], actorId: string, consentId: string, provider: string | null, tier: AiTier | null, task: ChatTask = 'ask',
): boolean {
  return consentsForChat(consents, actorId, '', task).some(c => c.id === consentId && c.mode === 'standing' && consentCovers(c, provider, tier, task));
}

/** "Anthropic · Standard, Most capable": what an approval covers for Ask POII, for the words beside it. */
export function consentModelWords(c: Pick<AiConsentView, 'provider' | 'tasks'>, task: ChatTask = 'ask'): string {
  const tiers = AI_TIERS.filter(t => c.tasks.some(x => x.task === task && x.tier === t));
  return `${providerLabel(c.provider)} · ${tiers.map(tierLabel).join(', ')}`;
}

/**
 * ADR-0018 §3, ADR-0022: the most capable model (`top`) only for someone whose allowance includes it (`ai_top_tier`:
 * the owner, or an approver the owner allowed it). `allowed` is `MeResponse.allowed`.
 */
export function mayChooseTier(allowed: readonly string[] | undefined, tier: AiTier): boolean {
  return tier !== 'top' || (allowed ?? []).includes('ai_top_tier');
}

/**
 * One model the message box offers (the New look's "Answer with"): its value for the form ("anthropic:mid"), its
 * short name ("Sonnet 5.5"), the words beside it (the provider when more than one is offered, and the tier's label),
 * and whether it is the one POII recommends for Ask POII: the settings' provider at Ask POII's own tier.
 */
export type ModelChoice = { value: string; name: string; hint: string; recommended: boolean };

type ProviderModels = ReadonlyArray<{ provider: AiProvider; tiers: ReadonlyArray<{ tier: AiTier; model: string | null; available: boolean }> }>;

/**
 * A model id as the message box names it, short: "claude-sonnet-5-5" → "Sonnet 5.5", "gpt-6.2-sol" → "GPT-6.2 Sol"
 * (lib/format's modelName without "Claude", and an OpenAI model's own name). Any other id as it is.
 */
export function shortModelName(id: string): string {
  const named = modelName(id);
  if (named !== id) return named.replace(/^Claude /, '');
  const gpt = /^gpt-(\d+(?:\.\d+)?)-([a-z]+)$/i.exec(id);
  return gpt ? `GPT-${gpt[1]} ${gpt[2]![0]!.toUpperCase()}${gpt[2]!.slice(1).toLowerCase()}` : id;
}

/**
 * The models the message box offers (ADR-0024 §8: only those that can be used, at most six): every tier of every
 * configured provider that is set up, the most capable one only for someone whose allowance includes it (ADR-0022).
 * `recommendedProvider` is the settings' provider: its model at Ask POII's tier is the recommended one.
 */
export function modelChoices(providers: ProviderModels, askTier: AiTier, allowed: readonly string[] | undefined, recommendedProvider?: AiProvider | null): ModelChoice[] {
  const usable = providers.flatMap(p =>
    AI_TIERS.flatMap(tier => {
      const t = p.tiers.find(x => x.tier === tier);
      return t?.available && t.model && mayChooseTier(allowed, tier) ? [{ provider: p.provider, tier, model: t.model }] : [];
    }));
  const several = new Set(usable.map(u => u.provider)).size > 1;
  const recommended = recommendedProvider ?? usable[0]?.provider ?? null;
  return usable.map(u => ({
    value: modelValue(u.provider, u.tier),
    name: shortModelName(u.model),
    hint: several ? `${providerLabel(u.provider)} · ${tierLabel(u.tier)}` : tierLabel(u.tier),
    recommended: u.provider === recommended && u.tier === askTier,
  }));
}

/** The one line under the models that says why the others are not offered (ADR-0024 §8). */
export function leftOutWords(count: number): string {
  return `${count === 1 ? 'One more model is' : `${count} more models are`} not offered here: not set up on this POII, or not in your AI allowance.`;
}

/** How many models of the configured providers the box leaves out: not set up, or not in the person's AI allowance. */
export function modelsLeftOut(providers: ProviderModels, allowed: readonly string[] | undefined): number {
  return providers.reduce((n, p) => n + AI_TIERS.filter(tier => {
    const t = p.tiers.find(x => x.tier === tier);
    return !(t?.available && t.model && mayChooseTier(allowed, tier));
  }).length, 0);
}

/** The chat's own approval to ask once that no longer covers its model (after "This did not help"): approving again replaces it. */
export function replacedConsent(consents: readonly AiConsentView[], chatId: string, provider: string | null): AiConsentView | null {
  return consents.find(c => c.mode === 'once' && c.subject.kind === 'chat' && c.subject.id === chatId && c.provider === provider) ?? null;
}

/** What is left with one provider: "Anthropic: $1.98 of $2.00 today, $19.50 of $20.00 this month". */
export function leftWords(usage: Pick<AiUsageResponse, 'providers'> | null, provider: string | null): string | null {
  const used = provider ? usage?.providers.find(u => u.provider === provider) : undefined;
  return used ? `${providerLabel(used.provider)}: ${leftOf(used.daily.remainingUsd, used.daily.capUsd)} today, ${leftOf(used.remainingUsd, used.capUsd)} this month` : null;
}

/** What is left with each of these providers, one after another: /ask's select may choose any of them. */
export function leftWordsAll(usage: Pick<AiUsageResponse, 'providers'> | null, providers: readonly string[]): string | null {
  const lines = providers.map(p => leftWords(usage, p)).filter((line): line is string => !!line);
  return lines.length ? lines.join('; ') : null;
}

// ----- the forms -------------------------------------------------------------------------------------------------------

const field = (fd: FormData, name: string): string => {
  const value = fd.get(name);
  return typeof value === 'string' ? value : '';
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isId = (value: string | undefined | null): value is string => typeof value === 'string' && UUID.test(value);
const isProvider = (value: string): value is AiProvider => value === 'anthropic' || value === 'openai';
const isTier = (value: string): value is AiTier => (AI_TIERS as string[]).includes(value);

/**
 * A message as the API takes it: line ends as one `\n` (a form post sends `\r\n`, and a browser counts a line break as
 * one character), 1 to 4,000 characters, not only white space.
 */
export function parseMessage(fd: FormData): { ok: true; message: string } | { ok: false; message: string } {
  const message = field(fd, 'message').replace(/\r\n?/g, '\n');
  if (!message.trim()) return { ok: false, message: 'Write your question first.' };
  if (message.length > ASK_MESSAGE_MAX) {
    return { ok: false, message: `A question is at most ${ASK_MESSAGE_MAX.toLocaleString('en-US')} characters; this one has ${message.length.toLocaleString('en-US')}.` };
  }
  return { ok: true, message };
}

/** The Idempotency-Key of one drawing of a form: a retry of the same press never saves or sends twice. */
export function formKeyOf(fd: FormData): string | null {
  const key = field(fd, 'formKey');
  return /^[A-Za-z0-9-]{8,100}$/.test(key) ? key : null;
}

export type ApprovalBody = {
  mode: 'once';
  subject: { kind: 'chat'; id: string };
  provider: AiProvider;
  tasks: Array<{ task: ChatTask; tier: AiTier }>;
  ceilingUsd: number | null;
  expiresAt?: string;
  replacesConsentId?: string;
};

/**
 * ADR-0020 §7: the approval to ask once for one chat: its provider, Ask POII at the chat's model (and the models an
 * approval it replaces named, `keep`), its own spending limit (USD 1.00 unless changed) and its end (24 hours unless
 * changed). The form's `ceiling` and `expiry`; `replaces` the chat's earlier approval. ADR-0024 §3: a chat of "Work with
 * a model" names the task `work` (its limit is USD 2.00 unless changed; the API adds the scope version and turn limit).
 */
export function approvalBody(
  fd: FormData, chatId: string, provider: AiProvider, tier: AiTier, limits: { expiryHours: ExpiryHours; maxCeilingUsd: number }, now: Date,
  task: ChatTask = 'ask',
): { ok: true; body: ApprovalBody } | { ok: false; message: string } {
  const tiers = new Set<AiTier>([tier]);
  for (const t of field(fd, 'keep').split(',').map(x => x.trim()).filter(Boolean)) if (isTier(t)) tiers.add(t);
  const ceiling = parseCeiling(field(fd, 'ceiling'), limits.maxCeilingUsd);
  if (!ceiling.ok) return ceiling;
  const hours = Number(field(fd, 'expiry') || limits.expiryHours.once.default);
  if (!expiryChoices('once', limits.expiryHours).some(c => c.hours === hours)) return { ok: false, message: 'Choose when the approval ends.' };
  const body: ApprovalBody = {
    mode: 'once',
    subject: { kind: 'chat', id: chatId },
    provider,
    tasks: AI_TIERS.filter(t => tiers.has(t)).map(t => ({ task, tier: t })),
    ceilingUsd: ceiling.ceilingUsd,
  };
  const expiresAt = expiresAtFor('once', hours, limits.expiryHours, now);
  if (expiresAt) body.expiresAt = expiresAt;
  const replaces = field(fd, 'replaces');
  if (isId(replaces)) body.replacesConsentId = replaces;
  return { ok: true, body };
}

export type PinnedPassage = { sourceId: string; revisionId: string; startChar: number; endChar: number };

export type StartForm = {
  message: string;
  how: AskHow;
  scope: { kind: 'workspace' } | { kind: 'source'; sourceId: string };
  pinned?: PinnedPassage;
  /** The provider and model the person chose (`model`, "anthropic:mid"), sent when the chat answers with AI. */
  provider?: AiProvider;
  tier?: AiTier;
  consentId?: string;
};

/**
 * The way the form says, if it is one of ASK_HOWS. "Find only, no AI" under the message box sends the form with
 * `findOnly`, whatever is chosen under the model.
 */
export function howOf(fd: FormData): AskHow | null {
  if (field(fd, 'findOnly') === '1') return 'without_ai';
  const how = field(fd, 'how');
  return (ASK_HOWS as readonly string[]).includes(how) ? (how as AskHow) : null;
}

/** One choice of the provider and model select: "anthropic:mid". */
export const modelValue = (provider: AiProvider, tier: AiTier): string => `${provider}:${tier}`;

/** The provider and model a `model` value names, or null. */
export function parseModel(value: string): { provider: AiProvider; tier: AiTier } | null {
  const [provider = '', tier = '', ...rest] = value.split(':');
  return !rest.length && isProvider(provider) && isTier(tier) ? { provider, tier } : null;
}

/** Reads the /ask form: the question, the way POII answers, the scope, the pinned passage, the provider and model. */
export function parseStartForm(fd: FormData): { ok: true; form: StartForm } | { ok: false; message: string } {
  const message = parseMessage(fd);
  if (!message.ok) return message;
  const how = howOf(fd);
  if (!how) return { ok: false, message: 'Choose how POII answers.' };
  const scopeSource = field(fd, 'scopeSourceId');
  const form: StartForm = { message: message.message, how, scope: isId(scopeSource) ? { kind: 'source', sourceId: scopeSource } : { kind: 'workspace' } };
  const pinned = pinnedOf(field(fd, 'pinnedSourceId'), field(fd, 'pinnedRevisionId'), field(fd, 'pinned'));
  if (pinned) {
    if (form.scope.kind !== 'source' || form.scope.sourceId !== pinned.sourceId) return { ok: false, message: 'Reload the page and try again.' };
    form.pinned = pinned;
  }
  if (how !== 'without_ai') {
    const chosen = field(fd, 'model');
    if (chosen) {
      const model = parseModel(chosen);
      if (!model) return { ok: false, message: 'Choose the provider and model again.' };
      form.provider = model.provider;
      form.tier = model.tier;
    } else if (how === 'approve') {
      return { ok: false, message: 'Choose the provider and model to approve.' };
    }
  }
  if (how === 'consent') {
    const consentId = field(fd, 'consentId');
    if (!isId(consentId)) return { ok: false, message: 'The approval is missing. Reload the page.' };
    form.consentId = consentId;
  }
  return { ok: true, form };
}

/** `?select=<start>-<end>` of one revision: the passage "Ask about this passage" pins, or null. */
export function pinnedOf(sourceId: string | undefined, revisionId: string | undefined, select: string | undefined): PinnedPassage | null {
  if (!isId(sourceId) || !isId(revisionId)) return null;
  const m = /^(\d{1,9})-(\d{1,9})$/.exec(select ?? '');
  if (!m) return null;
  const startChar = Number(m[1]);
  const endChar = Number(m[2]);
  return endChar > startChar && endChar - startChar <= ASK_PINNED_MAX ? { sourceId, revisionId, startChar, endChar } : null;
}

// ----- addresses -------------------------------------------------------------------------------------------------------

const withQuery = (path: string, params: Record<string, string | number | undefined>, hash?: string): string => {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== '') query.set(key, String(value));
  const text = query.toString();
  return `${path}${text ? `?${text}` : ''}${hash ? `#${hash}` : ''}`;
};

/** /ask, with a scope of one source, a pinned passage (`select` of `revision`), a way of answering, or all chats. */
export const askHref = (params: { source?: string; revision?: string; select?: string; how?: AskHow; all?: boolean } = {}): string =>
  withQuery('/ask', { source: params.source, revision: params.revision, select: params.select, how: params.how, all: params.all ? '1' : undefined });

/** The anchor of a turn: after a send the chat page opens there (ADR-0020 §9). */
export const turnAnchor = (turnNo: number): string => `turn-${turnNo}`;

/**
 * The `before` of the chat page that shows turn `turnNo` of a chat with `turnCount` turns, as "Earlier questions" pages
 * them (CHAT_PAGE_TURNS a page, the newest first: the newest page, then `before` its lowest turn, and so on); undefined
 * for the newest page.
 */
export function turnPageBefore(turnNo: number, turnCount: number): number | undefined {
  const page = Math.floor((turnCount - turnNo) / CHAT_PAGE_TURNS);
  return page > 0 ? turnCount + 1 - page * CHAT_PAGE_TURNS : undefined;
}

/** `before` as a form or the address gives it: 2 to 51 (`ChatDetailQuery`), else undefined. */
export function beforeParam(value: string | undefined): number | undefined {
  if (!value || !/^\d{1,2}$/.test(value)) return undefined;
  const n = Number(value);
  return n >= 2 && n <= 51 ? n : undefined;
}

/** The most jobs the chat's address names in `reading`: as many as one message may carry files. */
const READING_MAX = 5;

/**
 * A chat page: earlier turns (`before`), a question to ask again (`again`), "Go on" in the message box after a question
 * that stopped (`goOn`, ADR-0024 §4), a fixed notice or a failure code, the jobs reading files attached (`reading`), and
 * an anchor.
 */
export function chatHref(
  chatId: string,
  params: { before?: number; again?: number; goOn?: boolean; notice?: string; failed?: string; how?: AskHow; reading?: readonly string[] } = {},
  anchor?: string,
): string {
  const notice = params.notice && /^[a-z-]{1,40}$/.test(params.notice) ? params.notice : undefined;
  const failed = params.failed && /^[a-z_]{1,40}$/.test(params.failed) ? params.failed : undefined;
  const reading = (params.reading ?? []).filter(isId).slice(0, READING_MAX);
  return withQuery(
    `/ask/${encodeURIComponent(chatId)}`,
    { before: params.before, again: params.again, goon: params.goOn ? '1' : undefined, how: params.how, notice, failed, reading: reading.length ? reading.join(',') : undefined },
    anchor,
  );
}

/**
 * ADR-0024 §6 with ADR-0025 (the owner's decision of 2026-12-14): the jobs reading the files a message was sent with,
 * as `reading` names them in the chat's address (at most one per file a message may carry), so the page can say how
 * each one ended after it waited on it.
 */
export function readingParam(value: string | undefined): string[] {
  return [...new Set((value ?? '').split(',').filter(isId))].slice(0, READING_MAX);
}

/** The refusals of an attachment that say what was wrong with the file; any other end of its job is POII's own. */
const ATTACHMENT_REFUSALS = new Set(['attachment_not_text', 'attachment_never_send', 'attachment_too_large', 'attachment_limit']);
/**
 * How a job that read an attached file and did not attach it is put to the person: its refusal (never-send, too large,
 * one too many, a kind POII does not take), or `attachment_failed` for every failure of POII's own.
 */
export const attachmentFailureCode = (code: string | null | undefined): string => (code && ATTACHMENT_REFUSALS.has(code) ? code : 'attachment_failed');

/** ADR-0024 §3 and §13: the page that changes what a chat of "Work with a model" may read ("change" on the scope line). */
export const scopeHref = (chatId: string): string => `/ask/${encodeURIComponent(chatId)}/scope`;

// ----- the chat's evidence (ADR-0023 §2 and §4) ------------------------------------------------------------------------

/** The three views of a chat's evidence panel: where an answer's citations were said, the chat's marks, what was sent. */
export type EvidenceView = 'where' | 'marks' | 'sent';
export const EVIDENCE_VIEWS: readonly EvidenceView[] = ['where', 'marks', 'sent'];
/** The id of the panel: its links end with it, so the page opens there. */
export const EVIDENCE_ANCHOR = 'ask-evidence';

/** `evidence` as the address gives it: one of the views, else null (the panel closed on a phone and a tablet). */
export function evidenceParam(value: string | undefined): EvidenceView | null {
  return value !== undefined && (EVIDENCE_VIEWS as readonly string[]).includes(value) ? (value as EvidenceView) : null;
}

/**
 * The chat page with its evidence panel open at a view, for one question (`turn`), on the page of turns it is on
 * (`before`). A link, so the panel opens without JavaScript: beside the chat on a desktop, over it on a tablet and as
 * a bottom sheet on a phone. `cite`: the numbered place of the answer that "Where it was said" opens at (a citation's
 * number in the answer, numberedPlaces).
 */
export const evidenceHref = (chatId: string, params: { before?: number | null; view: EvidenceView; turn?: number; cite?: number }): string =>
  withQuery(
    `/ask/${encodeURIComponent(chatId)}`,
    { before: params.before ?? undefined, evidence: params.view, turn: params.turn, cite: params.cite },
    EVIDENCE_ANCHOR,
  );

/** `cite` from the address: the number of a place of an answer, 1 to 100 (20 statements of at most 5 citations). */
export function citeParam(value: string | undefined): number | null {
  if (!value || !/^\d{1,3}$/.test(value)) return null;
  const n = Number(value);
  return n >= 1 && n <= 100 ? n : null;
}

/**
 * The question whose evidence the panel shows: the one the address names when this page shows it; else the newest on
 * the page that has an answer; else the newest on the page.
 */
export function evidenceTurn<T extends { turnNo: number; answer: unknown }>(turns: readonly T[], asked: number | null): T | undefined {
  return turns.find(t => t.turnNo === asked) ?? [...turns].reverse().find(t => t.answer) ?? turns[turns.length - 1];
}

/**
 * A question's "Check before it is sent". ADR-0024 §3: for a chat of "Work with a model", `how: 'approve'` opens it as the
 * page that approves once for the chat ("Ask once"); without it, it sends this question and shows every step first.
 */
export const previewHref = (chatId: string, turnNo: number, how?: 'approve'): string =>
  `/ask/${encodeURIComponent(chatId)}/turns/${turnNo}/preview${how ? `?how=${how}` : ''}`;
/** The id of "Check before it is sent" drawn as a short sheet over the chat (app/ask/[id]/ChatCheck.tsx). */
export const CHECK_SHEET_ID = 'ask-check';
/**
 * Owner decision 34: the chat with "Check before it is sent" open as a short sheet for question
 * `turnNo`, at that question. Where Send goes in "Ask every time" for a form sent with JavaScript; the full page
 * (previewHref) is one link away from the sheet, and is where Send goes without JavaScript.
 */
export const checkSheetHref = (chatId: string, turnNo: number): string =>
  withQuery(`/ask/${encodeURIComponent(chatId)}`, { check: turnNo }, turnAnchor(turnNo));
export const sentHref = (chatId: string, turnNo: number): string => `/ask/${encodeURIComponent(chatId)}/turns/${turnNo}/sent`;
/** The chat in the reading view, where it is marked and confirmed like any source. */
export const chatReadingHref = (chatId: string, evidenceId?: string): string =>
  evidenceId ? `/sources/${encodeURIComponent(chatId)}/read?mark=${encodeURIComponent(evidenceId)}#mark-${encodeURIComponent(evidenceId)}` : `/sources/${encodeURIComponent(chatId)}/read`;

/** A turn number from the address: 1 to 50. */
export function turnParam(value: string | undefined): number | null {
  if (!value || !/^\d{1,2}$/.test(value)) return null;
  const n = Number(value);
  return n >= 1 && n <= 50 ? n : null;
}

// ----- what a turn shows -----------------------------------------------------------------------------------------------

/**
 * Where the chat's text after a turn's question ends, so the marks listed under its answer are its own: where the next
 * question starts. That is the next turn's message when the page shows it. When it does not ("Earlier questions" ends a
 * page before it), it is the next `user` block of the chat's reading layout: only questions are written as `user`
 * blocks, POII's answers and notes as `assistant` ones. With neither, the chat's newest turn runs to the end of the
 * text; for any other turn the end is not known, and null lists none of the marks rather than another turn's.
 */
export function answerEnd(
  turn: { turnNo: number; message: Pick<ChatTurnView['message'], 'endChar'> },
  next: { message: Pick<ChatTurnView['message'], 'startChar'> } | undefined,
  chat: { turnCount: number; blocks: readonly ReadingBlock[]; textLength: number },
): number | null {
  if (next) return next.message.startChar;
  const question = chat.blocks.find(b => b.type === 'message' && b.role === 'user' && b.start >= turn.message.endChar);
  if (question) return question.start;
  return turn.turnNo >= chat.turnCount ? chat.textLength : null;
}

/**
 * ADR-0023 (the chat's answer head): what follows "POII" over an answer, "answered with Anthropic Sonnet 5.5, 15:02 UTC",
 * the model as people say it (its id is under "Technical details"); POII's own answers ("Find only, no AI", "Nothing
 * covers this") say so without a model. The time alone on the day it is read, with the day before that.
 */
export function answerHeading(
  answer: Pick<NonNullable<ChatTurnView['answer']>, 'provider' | 'model' | 'answeredAt'>,
  state: ChatTurnView['state'],
  now: Date = new Date(),
): string {
  const at = shortTime(answer.answeredAt, now);
  if (state === 'answered_without_ai') return `found this without AI, ${at}`;
  if (answer.provider && answer.model) return `answered with ${answerModel(answer.provider, answer.model)}, ${at}`;
  return `answered, ${at}`;
}

/**
 * What a citation or an item opens: the Reader at the passage, in the revision used, drawn with the marker ("Open where
 * it was said"), not the form to mark it; a record at its own page. Null once gone.
 */
export function placeHref(p: Pick<ChatCitationView, 'recordId' | 'sourceId' | 'revisionId' | 'startChar' | 'endChar' | 'available'>): string | null {
  if (!p.available) return null;
  if (p.recordId) return `/records/${encodeURIComponent(p.recordId)}`;
  if (p.sourceId && p.revisionId && p.startChar !== null && p.endChar !== null) return readerPassageHref(p.sourceId, p.revisionId, p.startChar, p.endChar);
  return null;
}

/**
 * ADR-0020 §9: a citation names the source and revision ("Meeting notes, revision 2"), or the record and the version
 * cited. ADR-0025 §3: a passage of a file also names where it lies, in the words the Reader and a record's evidence use
 * ("Harbour report, revision 1, page 3").
 */
export function placeName(p: Pick<ChatCitationView, 'recordId' | 'recordVersionNo' | 'revisionNo' | 'title' | 'available' | 'place'>): string {
  if (!p.available || !p.title) return 'No longer available';
  if (p.recordId) return p.recordVersionNo ? `${p.title}, version ${p.recordVersionNo}` : p.title;
  return `${p.revisionNo ? `${p.title}, revision ${p.revisionNo}` : p.title}${placeSuffix(p)}`;
}

/** An item's name, as a citation's. */
export const itemName = (item: ChatTurnItemView): string => placeName(item);
export const itemHref = (item: ChatTurnItemView): string | null => placeHref(item);

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** "2 confirmed records, 1 awaiting review and 3 passages", the counts per label (none: "nothing"). */
export function labelCountWords(counts: ChatTurnCounts['found']): string {
  const parts = [
    counts.confirmed ? plural(counts.confirmed, 'confirmed record', 'confirmed records') : '',
    counts.replaced ? plural(counts.replaced, 'replaced record', 'replaced records') : '',
    counts.candidate ? plural(counts.candidate, 'record awaiting review', 'records awaiting review') : '',
    counts.source ? plural(counts.source, 'passage of a source', 'passages of sources') : '',
  ].filter(Boolean);
  if (!parts.length) return 'nothing';
  return parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/**
 * What a question's request carries, in a few words, for the short sheet of "Check before it is sent" (owner decision
 * 34): the question; the chat before it, when it goes too (from where the history starts); and the
 * records and passages found for this question, the passages with the number of files they come from. "Your question,
 * the chat so far and 6 passages from 3 files". The full page shows each of them.
 */
export function carriedWords(p: {
  turnNo: number;
  historyFrom: number;
  items: readonly Pick<ChatTurnPreviewResponse['items'][number], 'kind' | 'sourceId'>[];
}): string {
  const records = p.items.filter(item => item.kind === 'record').length;
  const passages = p.items.filter(item => item.kind === 'passage');
  const files = new Set(passages.map(item => item.sourceId).filter((id): id is string => !!id)).size;
  const parts = [
    'Your question',
    p.historyFrom >= p.turnNo ? '' : p.historyFrom > 1 ? `the chat from question ${p.historyFrom} on` : 'the chat so far',
    records ? plural(records, 'record', 'records') : '',
    passages.length ? `${plural(passages.length, 'passage', 'passages')}${files ? ` from ${plural(files, 'file', 'files')}` : ''}` : '',
  ].filter(Boolean);
  return parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/**
 * The short sheet's line, in the words of the full page's docked bar: what goes, to which model, at most what it
 * costs, and what is left today. "Your question and 6 passages from 3 files to Claude Sonnet 5.5, at most $0.0412.
 * Left today $1.20."
 */
export function checkSummary(
  p: Parameters<typeof carriedWords>[0] & Pick<ChatTurnPreviewResponse, 'model' | 'estimatedCostUsd' | 'remainingDailyCapUsd'>,
): string {
  return `${carriedWords(p)} to ${modelName(p.model)}, at most ${formatUsd(p.estimatedCostUsd)}. Left today ${formatUsd(p.remainingDailyCapUsd)}.`;
}

/**
 * ADR-0020 §4, "Where POII looked", written from the turn's own counts, never from a model: the scope, the person's
 * words it searched for, what it found and what it sent, and how many matches it left out because they are marked
 * never send to AI (a count, never a title).
 */
export function lookedLines(turn: Pick<ChatTurnView, 'counts' | 'searchWords' | 'state'>, scope: ChatScopeKind): string[] {
  const where = scope === 'source' ? 'the one source this chat is about and the records that quote it' : 'the whole workspace';
  const lines = [
    turn.searchWords.length
      ? `POII searched ${where} for your words: ${turn.searchWords.join(', ')}.`
      : `POII searched ${where}, but your question has no words to search for.`,
    `It found ${labelCountWords(turn.counts.found)}.`,
  ];
  if (turn.state === 'answered') lines.push(`It sent ${labelCountWords(turn.counts.sent)} with your question.`);
  if (turn.counts.neverSendLeftOut) {
    lines.push(`${plural(turn.counts.neverSendLeftOut, 'match was', 'matches were')} left out because ${turn.counts.neverSendLeftOut === 1 ? 'it is' : 'they are'} marked never send to AI.`);
  }
  return lines;
}

/** What the citation check removed, in one sentence; null when nothing was removed. */
export function removedWords(counts: Pick<ChatTurnCounts, 'statementsRemoved' | 'citationsRemoved'>): string | null {
  if (!counts.statementsRemoved && !counts.citationsRemoved) return null;
  const parts = [
    counts.citationsRemoved ? plural(counts.citationsRemoved, 'citation', 'citations') : '',
    counts.statementsRemoved ? plural(counts.statementsRemoved, 'statement', 'statements') : '',
  ].filter(Boolean);
  return `POII removed ${parts.join(' and ')} it could not check against what was sent: it never shows a statement it cannot point to.`;
}

/**
 * ADR-0020 §4: an answer with no checked citation to a confirmed record starts with "Not from confirmed records".
 * ADR-0024 §9: only its cited statements count; one of the model's own cites nothing and carries its own label.
 */
export function notFromConfirmed(statements: ReadonlyArray<{ citations: ReadonlyArray<{ label: ChatCitationLabel }> }>): boolean {
  const cited = statements.filter(st => st.citations.length > 0);
  return cited.length > 0 && !cited.some(st => st.citations.some(c => c.label === 'confirmed'));
}

/**
 * Whether a send was refused before anything went (`Nothing was sent.`), or POII cannot tell (the API did not answer in
 * time, this form was already used, or a first press of it is still on its way): the opening words of the failure banner,
 * so they never contradict what follows.
 */
export function failureOpening(code: string | null): string {
  return code === 'api_timeout' || code === 'api_unreachable' || code === 'idempotency_mismatch' || code === 'send_in_progress'
    ? 'It is not known whether it was sent.' : 'Nothing was sent.';
}

/**
 * Why a turn has no answer, by its failure code, in plain words. Nothing was sent twice; "Send again" makes a new
 * preview. `topTierMissing`: the person may use AI, but their allowance leaves out the most capable model this chat uses
 * (ADR-0022), which the API refuses with the same `role_not_allowed` as no AI at all.
 */
export function failureWords(code: string | null, context: { topTierMissing?: boolean } = {}): string {
  switch (code) {
    case 'ai_not_allowed':
      return 'Something this question would send is now marked never send to AI, so nothing was sent.';
    case 'cap_reached':
      return 'The daily or monthly AI spending limit is reached, or this question would go over it, so nothing was sent. “Find only, no AI” still answers.';
    case 'consent_required':
      return 'No approval of yours covers this chat any more, so nothing was sent. Approve again, or ask every time.';
    case 'consent_out_of_scope':
      return 'Your approval does not cover this question (another model, provider or material), so nothing was sent. Approve again, or ask every time.';
    case 'preview_stale':
    case 'preview_expired':
    case 'preview_used':
      return 'The preview no longer matched what would be sent, so nothing was sent. Send again to see a new one.';
    case 'refused':
      return 'The AI provider refused to answer. No answer was saved.';
    case 'truncated':
      return 'The answer stopped at the length limit, so POII did not use it. No answer was saved.';
    case 'malformed':
      return 'The answer was not in the format POII asks for, so POII did not use it. No answer was saved.';
    case 'out_of_credit':
      return 'The AI provider has no credit left. Nothing was charged. “Find only, no AI” still answers.';
    case 'provider_error':
    case 'network_error':
      return 'The AI provider could not be reached or answered with an error. No answer was saved.';
    case 'ai_disabled':
      return 'AI is off on this POII, so nothing was sent. “Find only, no AI” still answers.';
    case 'chat_turn_in_flight':
      return 'POII is still waiting for the answer to the question before; ask again when it is here.';
    case 'chat_archived':
      return 'This chat is archived, so it sends nothing. Unarchive it on its details page to ask again.';
    case 'chat_scope_gone':
      return 'The one source this chat is about was deleted, so the chat can no longer send. It stays readable.';
    case 'interrupted':
      return 'The question was on its way when POII stopped, so it is not known whether the provider answered. No answer was saved.';
    case 'provider_unavailable':
      return 'That AI provider is not set up on this POII, so nothing was approved and nothing was sent.';
    case 'tier_unavailable':
      return 'That model is not set up for this provider on this POII, so nothing was approved or sent, and no other model was used.';
    case 'authority_required':
    case 'role_not_allowed':
    case 'forbidden':
      return context.topTierMissing
        ? 'Your AI allowance does not include the most capable model this chat uses, so nothing was approved or sent. “Find only, no AI” still answers; to ask with AI, start a new chat with another model.'
        : 'Only someone who may spend on AI approves or sends with AI, so nothing was sent. “Find only, no AI” still answers.';
    case 'validation_failed':
    case 'invalid_expiry':
      return 'The approval was not given: check its spending limit and its end. Nothing was sent.';
    case 'conflict':
      return 'The approval this was to replace is no longer yours to replace, so nothing was approved or sent. Reload the page and try again.';
    case 'chat_not_yours':
      return 'Only the person who started this chat sends its questions.';
    case 'chat_turn_answered':
      return 'That question already has its answer. Ask again in a new message.';
    case 'chat_turn_not_latest':
      return 'Only the newest question of a chat is sent. Ask again in a new message.';
    case 'chat_turn_limit':
      return 'This chat holds the most questions a chat can. Continue in a new chat.';
    // ADR-0024 §12, "Work with a model".
    case 'attachment_not_text':
      return 'POII does not take this kind of file: it takes text, PDFs, Word, PowerPoint and Excel files and pictures, not sound, video, archives or programs. Nothing was attached and nothing was sent. Your question is saved; send it without the file, or attach another.';
    case 'attachment_reading':
      return 'POII is still reading a file you attached to this question. Send it once the file is read; nothing goes before that.';
    case 'attachment_never_send':
      return 'This file contains a passage from a source marked never send to AI. It was not attached and nothing was sent. Your question is saved.';
    case 'attachment_too_large':
      return 'This file is larger than an attachment may be. Nothing was attached and nothing was sent. Your question is saved.';
    case 'attachment_limit':
      return 'This message or this chat already holds as many attachments as it may. Nothing more was attached and nothing was sent. Your question is saved.';
    case 'attachment_failed':
      return 'POII could not take in the file you attached. Nothing was attached and nothing was sent. Your question is saved; try attaching it again.';
    case 'instructions_never_send':
      return 'Your own instructions contain a passage from a source marked never send to AI, so they were not saved and nothing was sent. Your question is still in the message box.';
    case 'turn_limit_too_low':
      return 'The limit for one question is too low to send even the first step of this one, so nothing was sent. Raise it on the chat’s page What the model may read (change, beside Looks in), or Find without AI.';
    case 'chat_scope_too_large':
      return 'More files or earlier chats are named than a chat may read. Nothing was changed and nothing was sent.';
    case 'chat_mode_fixed':
      return 'A chat keeps the way it works from its start. Start a new chat to work the other way.';
    case 'api_timeout':
    case 'api_unreachable':
      return 'POII did not answer in time. Your question is saved; reload the page to see whether it was sent.';
    case 'idempotency_mismatch':
      return 'This form was already used to send this question another way. Reload the page to see what was sent.';
    case 'send_in_progress':
      return 'Your first press is still on its way, so this one did nothing. Reload the page in a moment to see whether it was sent.';
    default:
      return code ? `There is no answer (code: ${code}).` : 'There is no answer.';
  }
}

/**
 * ADR-0020 §4, "This did not help": offered under the newest answer from a provider, while the chat is not on the most
 * capable model yet and that model is set up, to the person who may send with AI and whose allowance includes the most
 * capable model (`ai_top_tier`, ADR-0022): without it every later send would be refused, and nothing switches back.
 */
export function offersTopModel(c: {
  ai: boolean; mayTop: boolean; newest: boolean; answeredByProvider: boolean; chatTier: AiTier | null; topReady: boolean; aiAllowedRequested: boolean;
  archived: boolean;
}): boolean {
  return c.ai && c.mayTop && c.newest && c.answeredByProvider && c.chatTier !== 'top' && c.topReady && c.aiAllowedRequested && !c.archived;
}

/**
 * A retry of a form that sends a turn (a second press, or a resend after a network error): whether the turn was sent
 * since the form was drawn. Then the retry only opens the turn: approving again would replace the approval the first
 * send is going under. `drawnJobId` is the turn's job when the form was drawn (none for a question the form saves).
 */
export function sentSinceDrawn(turn: Pick<ChatTurnView, 'state' | 'jobId'>, drawnJobId: string | null): boolean {
  if (turn.state === 'waiting' || turn.state === 'answered' || turn.state === 'answered_without_ai') return true;
  return turn.state === 'failed' && (turn.jobId ?? null) !== (drawnJobId || null);
}

/**
 * ADR-0020 §9: what the polite live region says about the newest turn, so a new answer is announced when the page
 * shows it in place (with JavaScript, after the job ends). Empty while it waits: the job watcher speaks then.
 */
export function announcement(turn: Pick<ChatTurnView, 'turnNo' | 'state' | 'answer'> | undefined): string {
  if (!turn) return '';
  switch (turn.state) {
    case 'answered':
    case 'answered_without_ai': {
      const n = turn.answer?.statements.length ?? 0;
      return `The answer to question ${turn.turnNo} is here${n ? `, with ${plural(n, 'statement', 'statements')}` : ''}.`;
    }
    case 'failed':
      return `There is no answer to question ${turn.turnNo}.`;
    default:
      return '';
  }
}

// ----- the chat beside its evidence (ADR-0023 §4, the New look) ---------------------------------------------------------

const pad2 = (n: number) => String(n).padStart(2, '0');

/** "15:02 UTC" on the day it is read; "14 Dec 2026, 15:02 UTC" before. UTC, like every time on screen. */
export function shortTime(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const time = `${pad2(date.getUTCHours())}:${pad2(date.getUTCMinutes())} UTC`;
  return date.toISOString().slice(0, 10) === now.toISOString().slice(0, 10) ? time : `${formatDay(iso)}, ${time}`;
}

/** The model as people say it, after its provider: "Anthropic Sonnet 5.5", "OpenAI GPT-5.1 mini"; an unknown id as it is. */
export function answerModel(provider: string, model: string): string {
  const said = modelName(model);
  return `${providerLabel(provider)} ${provider === 'anthropic' ? said.replace(/^Claude /, '') : said}`;
}

/** One place an answer cites, numbered as its citations are: the first place cited is 1, then the next new one. */
export type NumberedPlace = {
  no: number;
  key: string;
  href: string | null;
  name: string;
  label: ChatCitationLabel;
  quote: string | null;
  /** The statements that cite it, by number. */
  statements: number[];
  /** Where it is: a passage (source, revision, characters) or a record. */
  recordId: string | null;
  sourceId: string | null;
  revisionId: string | null;
  startChar: number | null;
  endChar: number | null;
};

type Cited = ChatCitationView;
const placeKey = (c: Cited): string => `${placeHref(c) ?? placeName(c)}\u0000${c.quote ?? ''}`;

/**
 * The places an answer cites, each once, numbered in the order the answer first cites them, and the number of any one
 * of its citations: the answer's numbered chips and the evidence panel's "Sources in this answer" use the same numbers.
 */
export function numberedPlaces(statements: ReadonlyArray<{ statementNo: number; citations: readonly Cited[] }>): {
  places: NumberedPlace[];
  numberOf: (citation: Cited) => number;
} {
  const byKey = new Map<string, NumberedPlace>();
  for (const st of statements) {
    for (const c of st.citations) {
      const key = placeKey(c);
      const known = byKey.get(key);
      if (known) {
        if (!known.statements.includes(st.statementNo)) known.statements.push(st.statementNo);
        continue;
      }
      byKey.set(key, {
        no: byKey.size + 1, key, href: placeHref(c), name: placeName(c), label: c.label, quote: c.quote, statements: [st.statementNo],
        recordId: c.recordId, sourceId: c.sourceId, revisionId: c.revisionId, startChar: c.startChar, endChar: c.endChar,
      });
    }
  }
  return { places: [...byKey.values()], numberOf: c => byKey.get(placeKey(c))?.no ?? 0 };
}

/**
 * What a turn's item codes stand for, by name: POII gives the model each item under a code ("M3"), and a model may write
 * the code in its words ("POII found this in M1"). People read names, never codes (ADR-0014): "Depot planning, revision 1".
 */
export function itemCodeNames(turn: {
  items: readonly ChatTurnItemView[];
  statements: ReadonlyArray<{ citations: readonly ChatCitationView[] }>;
}): Map<string, string> {
  const names = new Map<string, string>();
  for (const st of turn.statements) for (const c of st.citations) if (!names.has(c.itemKey)) names.set(c.itemKey, placeName(c));
  for (const item of turn.items) if (!names.has(item.key)) names.set(item.key, placeName(item));
  return names;
}

/** A statement's words with each code of the turn's items written as the name of what it is; other words as they are. */
export const withoutItemCodes = (text: string, names: ReadonlyMap<string, string>): string =>
  names.size ? text.replace(/\b[A-Z][1-9][0-9]{0,3}\b/g, code => names.get(code) ?? code) : text;

/** "1 source", "3 sources": what an answer rests on, on the button that opens its evidence. */
export const sourcesWords = (n: number): string => plural(n, 'source', 'sources');

/** "Cited by statement 2", "Cited by statements 1, 3". */
export const citedByWords = (statements: readonly number[]): string =>
  statements.length === 1 ? `Cited by statement ${statements[0]}` : `Cited by statements ${statements.join(', ')}`;

/** The one line under an answer: "This reply $0.0110. Left today $1.97 of $2.00." The rest stays folded under it. */
export function replyCostLine(cost: Pick<AiReplyCost, 'callUsd'> & { daily: Pick<AiReplyCost['daily'], 'remainingUsd' | 'capUsd'> }): string {
  return `This reply ${formatUsd(cost.callUsd)}. Left today ${leftOf(cost.daily.remainingUsd, cost.daily.capUsd)}.`;
}

/** Where a passage sits in its source's text, as the evidence panel says it: who said it, in which message, and when. */
export type PassageContext = {
  /** The words just before the quoted ones and just after them, in the same paragraph or message, shortened with "…". */
  before: string;
  after: string;
  /** The message holding it, in a conversation; null in a document. */
  message: { index: number; speaker: string; at: string | null } | null;
};

const CONTEXT_CHARS = 160;

/**
 * The words around a passage (characters `start` to `end` of `text`) in the block that holds its start, as the Reader
 * shows them (a block's slices, so the importer's quote markers and the message's header line are left out), and the
 * message that block is. Null when no block holds the passage.
 */
export function passageContext(text: string, blocks: readonly ReadingBlock[], start: number, end: number, max = CONTEXT_CHARS): PassageContext | null {
  const block = blocks.find(b => b.ranges.some(([a, z]) => start >= a && start < z)) ?? blocks.find(b => start >= b.start && start < b.end);
  if (!block) return null;
  const shown = (from: number, to: number) =>
    block.ranges.flatMap(([a, z]) => (Math.max(a, from) < Math.min(z, to) ? [text.slice(Math.max(a, from), Math.min(z, to))] : [])).join(' ').replace(/\s+/g, ' ');
  const lead = shown(block.start, start);
  const rest = shown(end, block.end);
  const cutStart = (words: string) => {
    if (words.length <= max) return words;
    const cut = words.slice(words.length - max);
    const space = cut.indexOf(' ');
    return `…${(space >= 0 && space < max / 2 ? cut.slice(space + 1) : cut).trimStart()}`;
  };
  const cutEnd = (words: string) => {
    if (words.length <= max) return words;
    const cut = words.slice(0, max);
    const space = cut.lastIndexOf(' ');
    return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
  };
  return {
    before: cutStart(lead.trimStart()),
    after: cutEnd(rest.trimEnd()),
    message: block.type === 'message' ? { index: block.index, speaker: block.speaker, at: block.at } : null,
  };
}
