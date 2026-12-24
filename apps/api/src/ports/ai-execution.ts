// AI-execution port (ADR-0007). Every AI action is two steps: `preview` returns exactly the text that would
// be sent, the provider, the model and the estimated cost; `execute` sends only that previewed text, bound
// by a preview id that expires. Adapters: `off` (default, manual only) and the gated provider execution
// (apps/api/src/ai/execution.ts) that wraps the Anthropic and OpenAI provider clients.
// ADR-0019: under a person's consent (`once` or `standing`), `run` does both steps in one request, bound by the same
// stored preview and sha256, with disclosure at both steps; "what was sent" is rebuilt from the preview row
// (apps/api/src/ai/disclosure-sent.ts, outside this port because it answers with AI off).
// ADR-0018 §6: a preview names a stored result for exactly the same text, model and instructions (`reuse`); using it
// (execute with `reuse`, or run, which prefers it) sends nothing and spends nothing (apps/api/src/ai/result-cache.ts).
// The manual journey never depends on this port.
import type { ChatReadView } from '@poii/contracts';
import type { RequestContext } from '../common/request-context.js';
import type { Exec } from '../db/types.js';

export const aiProviderNames = ['anthropic', 'openai'] as const;
export type AiProviderName = (typeof aiProviderNames)[number];

export const candidateKinds = ['fact', 'requirement', 'decision', 'question'] as const;
export type CandidateKind = (typeof candidateKinds)[number];

/**
 * ADR-0018 §1: three tiers of model per provider. The task decides the tier; the settings decide each tier's model.
 * `top` is used only when a person chooses it: never as a fallback, never picked by POII.
 */
export const aiTiers = ['small', 'mid', 'top'] as const;
export type AiTier = (typeof aiTiers)[number];

/**
 * The AI tasks built so far. `find_decisions`: candidate records in a span of one source (ADR-0007). `ask`: one turn of an
 * Ask POII chat (ADR-0020), previewed and sent through the chat (`previewAsk`, `sendAsk`), never as a span. `organise`
 * (ADR-0021): suggestions of labels, projects and folders for the passages of one source, sent only when a person asks.
 */
export const aiTasks = ['find_decisions', 'ask', 'organise'] as const;
export type AiTask = (typeof aiTasks)[number];
/** The tasks a preview (a span, or one source's passages for `organise`) and a run may name: every task but `ask` (ADR-0020 §6). */
export type AiSpanTask = Exclude<AiTask, 'ask'>;

/** ADR-0018 §1: the tier each task uses unless a person chooses another (default, owner to confirm). */
export const TASK_DEFAULT_TIER: Readonly<Record<AiTask, AiTier>> = { find_decisions: 'mid', ask: 'mid', organise: 'small' };
/**
 * ADR-0024, "Work with a model": a chat turn of several rounds. Not among `aiTasks`, which name what `POST /v1/ai/preview`
 * and the status list; it is sent only from its chat, and its ledger rows, previews and consents name it.
 */
export const WORK_TASK = 'work' as const;
/** ADR-0024 §8: the tier a chat of the second mode works at when it names none (the first mode's, ADR-0020). */
export const WORK_DEFAULT_TIER: AiTier = 'mid';
/** Every task a ledger row, a preview or a consent can name. */
export type AiLedgerTask = AiTask | typeof WORK_TASK;

/** ADR-0021 §3: `new`, only passages no earlier organising request of the source covered; `all`, every passage again. */
export type OrganiseScope = 'new' | 'all';

/** What the caller asks to preview: one source span, optionally with existing records as context. */
export interface AiPreviewRequest {
  sourceId: string;
  /** Defaults to the source's current revision. */
  revisionId?: string;
  /** Defaults to the whole revision. UTF-16 code units, like every locator. */
  startChar?: number;
  endChar?: number;
  /** Existing records included as "already recorded" context so the model does not repeat them. */
  recordIds?: string[];
  /** Defaults to POII_AI_PROVIDER_DEFAULT, then the first configured provider. */
  provider?: AiProviderName;
  /** ADR-0018: the task (`find_decisions`, the default, for a span; `organise` for one source's passages) and, when a person chooses one, the tier. */
  task?: AiSpanTask;
  /** Defaults to the task's tier (TASK_DEFAULT_TIER). Never changed by POII: an unavailable tier is refused. */
  tier?: AiTier;
  /** `organise` only (ADR-0021 §3, §4): which passages (default `new`) and which part of several (from 1, the default). */
  scope?: OrganiseScope;
  part?: number;
}

/** ADR-0019 §5: a preview request sent under the caller's own consent, in one request (`POST /v1/ai/run`). */
export interface AiRunRequest extends AiPreviewRequest {
  consentId: string;
  /**
   * ADR-0018 §6: left out or true, a stored result for exactly this text, model and instructions is used when there is
   * one (nothing sent, nothing spent); false calls the provider again ("Run again") and replaces it.
   */
  reuse?: boolean;
}

/**
 * ADR-0021 §9: one request of an organising run (the `ai.organise_run` job), sent under the run's consent: the run's own
 * approval, a `once` approval of its one source, or a standing approval. Never through `POST /v1/ai/run`.
 */
export interface OrganiseRunPartRequest {
  sourceId: string;
  provider: AiProviderName;
  tier: AiTier;
  scope: OrganiseScope;
  /** 1-based, as the run planned it: coverage is read as it was when the run started (`coveredBefore`). */
  part: number;
  consentId: string;
  /** The run's job: a run approval covers only the requests its own job makes, for sources on its list. */
  jobId: string;
  /** Derived from the job, the source and the part, so a job taken over after a crash never sends a part twice. */
  previewId: string;
  /** When the run started: coverage recorded later (by the run itself) does not move its parts. */
  coveredBefore: Date;
}

/**
 * ADR-0018 §6: a stored result for exactly the same text, model and instructions in this workspace. Using it sends
 * nothing and spends nothing; its candidates are anchored again against the current text.
 */
export interface AiReuseOffer {
  resultId: string;
  task: AiTask;
  provider: AiProviderName;
  model: string;
  tier: AiTier;
  /** When the provider answered; the result is removed 90 days later (`expiresAt`). */
  madeAt: Date;
  expiresAt: Date;
  lastUsedAt: Date | null;
  /** What the call that made it cost, at the prices of `priceVersion`: reported usage, or the upper estimate without it. */
  costThenUsd: number;
  costBasis: 'reported' | 'estimate';
  priceVersion: string;
  /** How many candidates the stored answer holds, before they are anchored again and rejected ones are left out. */
  candidateCount: number;
  /** The preview of the call that made it: "what was sent" then. */
  madeWithPreviewId: string;
}

/** A stored result as a reply used it: the offer, and how many of its candidates were left out as rejected before. */
export interface AiReuseUsed extends AiReuseOffer {
  /** Candidates not made again because a rejected AI candidate of the same model stands for each (ADR-0015 §6). */
  leftOutRejected: number;
}

/** ADR-0019 §1: how a request was approved. `every_request` needs no consent row. */
export type AiConsentModeName = 'every_request' | 'once' | 'standing';

/** The same request at the task's own tier, for comparing prices (ADR-0018 §3: "about twice the cost"). */
export interface AiDefaultTierEstimate {
  tier: AiTier;
  model: string;
  estimatedCostUsd: number;
}

export interface AiPreview {
  previewId: string;
  provider: AiProviderName;
  model: string;
  task: AiTask;
  tier: AiTier;
  /** The task's own tier; `tier` differs from it only when a person chose another. */
  defaultTier: AiTier;
  /** The price table the estimate used (its date, YYYY-MM-DD). Execute refuses a preview priced with another. */
  priceVersion: string;
  /** The same request at the task's own tier, when this preview uses another and that tier is available. */
  comparedToDefault: AiDefaultTierEstimate | null;
  /** Exactly what will be sent as the single user message, byte for byte. Nothing else carries source text. */
  promptText: string;
  promptSha256: string;
  sourceId: string;
  revisionId: string;
  startChar: number;
  endChar: number;
  recordIds: string[];
  inputTokensEstimate: number;
  maxOutputTokens: number;
  /** Upper estimate: estimated input plus the maximum output, at the model's list price. This is what is reserved. */
  estimatedCostUsd: number;
  /** What is left of this provider's monthly cap now (cap minus spent minus reserved). */
  remainingCapUsd: number;
  monthlyCapUsd: number;
  /** ADR-0015 §11: the daily cap in force and what is left of it today (UTC). A send must fit both. */
  dailyCapUsd: number;
  remainingDailyCapUsd: number;
  expiresAt: Date;
  /** ADR-0018 §6: the stored result for exactly this text, model and instructions, when there is one. */
  reuse: AiReuseOffer | null;
  /** ADR-0021: an `organise` preview's part, passages and vocabulary; null for other tasks. */
  organise: OrganisePreviewInfo | null;
}

/** ADR-0021: how many labels, projects and folders. */
export interface OrganiseNameCounts {
  labels: number;
  projects: number;
  folders: number;
}

/** ADR-0021 §3 to §5: what one `organise` request holds, as counts (the contract's `AiOrganisePreview`). */
export interface OrganisePreviewInfo {
  scope: OrganiseScope;
  part: number;
  parts: number;
  passages: { total: number; covered: number; tooLong: number; toSend: number; inThisPart: number };
  vocabulary: { sent: OrganiseNameCounts; leftOut: OrganiseNameCounts; withheld: OrganiseNameCounts };
}

/**
 * One item of an organising answer, its references mapped to ids and checked against the request (ADR-0021 §6). The
 * labels module's SuggestionsService checks the rest against the stored text and stores it as a `suggested` row.
 */
export interface OrganiseItem {
  what:
    | { kind: 'label'; labelId: string }
    | { kind: 'new_label'; labelKind: string; name: string; mentionType: string | null }
    | { kind: 'filing'; projectId: string }
    | { kind: 'filing'; folderId: string };
  on: 'source' | 'passage';
  /** The evidence passage: a `source_passage` id of the request's revision. */
  passageId: string;
  quote: string;
  confidence: number;
}

/** ADR-0021: an `organise` answer, checked against its request. Output is data: nothing in it changes a state. */
export interface OrganiseAnswer {
  scope: OrganiseScope;
  part: number;
  parts: number;
  items: OrganiseItem[];
  /** Items dropped by the request's own checks, per reason (`unknown_ref`, `bad_new_label`, `not_allowed_here`, `over_limit`). */
  dropped: Record<string, number>;
  /** The normalised hash of every passage the request held, each once: covered when `complete`. */
  passageHashes: string[];
  /** ADR-0021 §3: a complete answer (`ok`, not stopped early) or a reused result; only then are its passages covered. */
  complete: boolean;
}

/** One candidate the model proposed, located in the source revision (offsets already verified against the text). */
export interface ExtractedCandidate {
  kind: CandidateKind;
  title: string;
  body: string;
  /** Offsets in the source revision (UTF-16 code units). */
  startChar: number;
  endChar: number;
}

/** `out_of_credit`: the provider refused because the account has no API credit or quota left. Never retried. */
export type AiOutcome = 'ok' | 'malformed' | 'refused' | 'truncated' | 'provider_error' | 'out_of_credit' | 'network_error';

/**
 * What an AI reply belongs to, for its running total (ADR-0015 §11): an extraction from one source (`source`), or an Ask
 * POII chat (`chat`, ADR-0020 §7: every `ask` call of its turns).
 */
export interface AiSubject {
  kind: 'source' | 'chat';
  id: string;
}

/** What is left of one cap for the provider that answered, right after the call, and when the period starts again. */
export interface AiCapLeft extends AiUsagePeriod {
  resetsAt: Date;
}

/**
 * ADR-0015 §11, cost on every reply: this call's cost, the running total of what the reply belongs to, and what is
 * left today and this month of the provider's caps. Amounts follow the ledger: a call's cost comes from the provider's
 * reported usage at the list price; without reported usage the preview's upper estimate stays counted (`estimate`);
 * a refusal with the provider's error envelope counts nothing (`not_billed`).
 */
export interface AiReplyCost {
  callUsd: number;
  basis: 'reported' | 'estimate' | 'not_billed';
  /** The price table the call was settled at (its date). */
  priceVersion: string;
  /** Input tokens read from the provider's cache, part of the input; null when the provider reported no usage. */
  cacheReadTokens: number | null;
  total: AiSubject & {
    /** Every call for the subject so far, this one included, across providers and months. */
    totalUsd: number;
    /** The part of totalUsd that is an estimate: calls in progress, and calls whose provider reported no usage. */
    estimatedUsd: number;
    calls: number;
  };
  daily: AiCapLeft;
  monthly: AiCapLeft;
  /**
   * ADR-0019 §7: under a consent, what it has spent so far (settled plus reserved, `estimatedUsd` the part that is an
   * estimate) and what is left of its ceiling (null without a ceiling). Null in `every_request`.
   */
  consent: { ceilingUsd: number | null; spentUsd: number; estimatedUsd: number; remainingUsd: number | null } | null;
}

export interface AiExecution {
  previewId: string;
  provider: AiProviderName;
  model: string;
  task: AiTask;
  tier: AiTier;
  sourceId: string;
  revisionId: string;
  /** The context records sent with the text, as previewed. */
  recordIds: string[];
  promptSha256: string;
  /** ADR-0019 §6: the length of the text sent, in UTF-16 code units; `GET /v1/ai/sent/:previewId` shows the text. */
  promptChars: number;
  /** ADR-0019: the mode the request was sent in, and the consent it used (null in `every_request`). */
  consentMode: AiConsentModeName;
  consentId: string | null;
  outcome: AiOutcome;
  candidates: ExtractedCandidate[];
  /** Readable problems: malformed output, dropped candidates, provider errors. Never contains prompt text. */
  errors: string[];
  /**
   * `inputTokens` is the whole input; `cacheReadTokens` and `cacheWriteTokens` are the parts of it settled at the cache
   * prices (null when no usage was reported). ADR-0018 §4.
   */
  usage: {
    inputTokens: number | null; outputTokens: number | null; cacheReadTokens: number | null; cacheWriteTokens: number | null;
    reservedUsd: number; costUsd: number; reconciled: boolean;
  };
  /**
   * Null when the reply used a stored result (`reuse`: nothing was sent or counted), or when the ledger could not be read
   * after the call; the cost is settled and the candidates stored either way.
   */
  cost: AiReplyCost | null;
  /** ADR-0018 §6: the stored result this reply used instead of calling the provider; null when the provider was called. */
  reuse: AiReuseUsed | null;
  /** ADR-0018 §6: the stored result this reply's answer was kept as (complete answers only), or null. */
  storedResultId: string | null;
  /** ADR-0021: an `organise` answer (its `candidates` are empty); null for other tasks. */
  organise: OrganiseAnswer | null;
}

/** USD per million tokens (pricing.ts), with the long-prompt rates where the model has them. */
export interface AiModelPricing {
  inputUsdPerMTok: number;
  outputUsdPerMTok: number;
  cacheWriteUsdPerMTok: number;
  cacheReadUsdPerMTok: number;
  longContext: {
    overInputTokens: number; inputUsdPerMTok: number; outputUsdPerMTok: number; cacheWriteUsdPerMTok: number; cacheReadUsdPerMTok: number;
  } | null;
}

/** ADR-0018 §2: one provider's model for one tier, and whether it can be used. */
export interface AiTierStatus {
  tier: AiTier;
  model: string;
  available: boolean;
  /** Why the tier cannot be used, when it is not available. */
  reason: string | null;
  pricing: AiModelPricing | null;
  /**
   * ADR-0019 §5: the most one request can cost at this tier's model within POII's limits on input and output (the largest
   * upper estimate it can reserve). Null when the model has no price.
   */
  perRequestMaxUsd: number | null;
  /** The same for each task at this model (ADR-0021: organising's requests are sized differently); null without a price. */
  perRequestMaxUsdByTask: Record<AiLedgerTask, number | null>;
}

export interface AiProviderStatus {
  provider: AiProviderName;
  /** True when at least one tier can be used: AI on, the key set and the tier's model priced. */
  configured: boolean;
  /** The model of finding decisions' own tier (mid), as before tiers existed; `tiers` lists all three. */
  model: string;
  /** Why the provider cannot be used, when it is not configured. */
  reason: string | null;
  /** The caps in force (stored by the owner, or the setting); see GET /v1/ai/caps for which. */
  monthlyCapUsd: number;
  dailyCapUsd: number;
  /** The list price of `model`, input and output. */
  pricing: { inputUsdPerMTok: number; outputUsdPerMTok: number } | null;
  tiers: AiTierStatus[];
}

export interface AiStatusInfo {
  enabled: boolean;
  defaultProvider: AiProviderName | null;
  /** The price table's version: the date its prices were read (ADR-0018 §4). */
  priceVersion: string;
  /** Each task and the tier it uses unless a person chooses another. */
  tasks: Array<{ task: AiTask; tier: AiTier }>;
  providers: AiProviderStatus[];
  previewTtlSeconds: number;
  maxInputChars: number;
  maxOutputTokens: number;
  logRequestText: boolean;
}

/** One period's ledger against its cap: spent (settled), reserved (calls in flight) and what remains. */
export interface AiUsagePeriod {
  capUsd: number;
  spentUsd: number;
  reservedUsd: number;
  remainingUsd: number;
  calls: number;
}

/** A provider's month (top level, as before) and, since ADR-0015 §11, its UTC day. */
export interface AiUsageRow extends AiUsagePeriod {
  provider: AiProviderName;
  daily: AiUsagePeriod;
}

export interface AiUsageInfo {
  /** Calendar month in UTC, YYYY-MM. */
  month: string;
  /** When the month's figures start again (the first instant of the next UTC month). */
  monthResetsAt: Date;
  /** Calendar day in UTC, YYYY-MM-DD. */
  day: string;
  /** When the day's figures start again (the next UTC midnight). */
  dayResetsAt: Date;
  providers: AiUsageRow[];
}

export interface AiExecutionPort {
  readonly name: string;
  readonly enabled: boolean;
  /** What the configuration says; the caps are the settings (AiService puts the caps in force on them). */
  status(): AiStatusInfo;
  /** This month and this UTC day per provider, against the caps in force for the request's workspace. */
  usage(ctx: RequestContext): Promise<AiUsageInfo>;
  preview(ctx: RequestContext, request: AiPreviewRequest): Promise<AiPreview>;
  /** A stored, unused, unexpired preview with its text rebuilt and verified. Sends nothing. */
  getPreview(ctx: RequestContext, previewId: string): Promise<AiPreview>;
  /**
   * Sends the previewed text. ADR-0018 §6: with `reuse`, the stored result for exactly this text, model and instructions
   * is used instead (409 reuse_unavailable when there is none any more; nothing is sent then either).
   */
  execute(ctx: RequestContext, previewId: string, options?: { reuse?: boolean }): Promise<AiExecution>;
  /**
   * ADR-0019 §5: preview and execute in one request under the caller's consent. `previewId` is the id the preview gets
   * (derived from the Idempotency-Key, so a retry can never send twice); a new id when omitted.
   */
  run(ctx: RequestContext, request: AiRunRequest, options?: { previewId?: string }): Promise<AiExecution>;
  /**
   * ADR-0021 §9: one part of one source of an organising run, preview and send in one step under the run's consent, in
   * the order of `run` (the consent, disclosure, the scope with the run's job, the preview with the derived id, then the
   * execute path, which prefers a stored result). `POST /v1/ai/run` still refuses organising.
   */
  runOrganise(ctx: RequestContext, request: OrganiseRunPartRequest): Promise<AiExecution>;
  /**
   * ADR-0020 §3, §6 and §7: the request of one Ask POII turn, built and stored as a preview (ADR-0019 §5 steps 1 to 4:
   * under the caller's consent when one is named, then disclosure of everything the request holds, its history included,
   * then the scope, then the preview with its new items). Sends nothing.
   */
  previewAsk(ctx: RequestContext, request: AiAskRequest): Promise<AiAskPreview>;
  /**
   * ADR-0020 §6, the job's part (ADR-0019 §5 steps 5 and 6): disclosure again, the request rebuilt and its hash compared,
   * the consent read again and the cost reserved under the provider's lock, the preview claimed, the call, the settlement.
   * Never called twice for one preview: a claimed preview is 409 preview_used. The answer is returned unchecked.
   */
  sendAsk(ctx: RequestContext, previewId: string): Promise<AiAskSent>;
  /**
   * ADR-0024 §2, §3, §4 and §11, the first request of one turn of "Work with a model", built and stored as a preview (under
   * the caller's consent when one is named: the consent in force, disclosure of everything the request holds, the scope
   * check that uses the chat's scope version and its turn limit, then the preview with its envelope). Sends nothing.
   */
  previewWork(ctx: RequestContext, request: AiAskRequest): Promise<AiWorkPreview>;
  /**
   * ADR-0024 §2, §4, §5 and §11, the job's part of a turn of "Work with a model": the first request rebuilt and proven by
   * its hash, the turn limit reserved whole under the provider's lock (caps, the person's cap, the consent's ceiling),
   * then round after round: disclosure, the person's rights and the consent again, the round's own upper bound against
   * the turn limit, the request's hash stored before it is sent, the call, the reads served with every check; then the
   * ledger settled at the sum of the rounds. Never sends a round twice: a claimed preview is 409 preview_used, and a
   * turn whose rounds were begun by an earlier run is settled (a round without an end at its upper bound) and not sent
   * again. The answer goes back unchecked.
   *
   * With `from` (§15 PR 6, after the person's check under "Ask every time"): the turn goes on with round `from.roundNo`,
   * whose request is rebuilt from the preview, every round before it and the reads the person decided, and must be the
   * one the person chose (`from.requestSha256`, else 409 preview_stale). What the turn limit has not yet spent is
   * reserved again as one more ledger row of the same preview, under the provider's lock.
   */
  sendWork(ctx: RequestContext, previewId: string, from?: AiWorkFrom): Promise<AiWorkSent>;
  /**
   * ADR-0024 §3 (§15 PR 6), "Ask every time": what the model asks to read in the newest round of a turn waiting for the
   * person, as "Send these" would serve it, and the exact next request for each choice, by hash. Nothing is kept: the
   * reads are served inside a transaction that is rolled back, so nothing is read for the model and nothing is sent.
   * 409 `chat_round_not_waiting` when that round does not wait; 409 ai_not_allowed or preview_stale when the turn cannot
   * go on (`details.turnEnds` true).
   */
  checkWorkRound(ctx: RequestContext, previewId: string, roundNo: number): Promise<AiWorkRoundCheck>;
  /**
   * ADR-0024 §3 (§15 PR 6): the person's choice on the reads of round `roundNo`, in the caller's transaction (which holds
   * the chat's row lock): each read served (checked again) or refused with the person's line, then the next request
   * rebuilt; it must be `requestSha256`, the one the person saw (409 preview_stale otherwise; the caller rolls back).
   * Sends nothing: the caller queues the job that goes on with `sendWork(…, from)`.
   */
  decideWorkRound(tx: Exec, ctx: RequestContext, decision: AiWorkDecision): Promise<AiWorkFrom>;
}

/** Where a turn of "Work with a model" goes on after the person's check: the next round and the request it sends. */
export interface AiWorkFrom {
  roundNo: number;
  requestSha256: string;
}

/** The person's choice on the reads of one round held under "Ask every time". */
export interface AiWorkDecision {
  previewId: string;
  roundNo: number;
  choice: 'send' | 'without';
  requestSha256: string;
}

/** One choice of a round's check: the next request, by hash, with what it adds after the round's request and reply. */
export interface AiWorkRoundChoice {
  requestSha256: string;
  results: AiToolResult[];
  note: string | null;
  requestChars: number;
  estimatedCostUsd: number;
}

/** ADR-0024 §3: a round held for the person's check, and what each choice would send. */
export interface AiWorkRoundCheck {
  previewId: string;
  roundNo: number;
  requestSha256: string;
  reply: { replySha256: string; itemCount: number };
  asked: ChatReadView[];
  send: AiWorkRoundChoice;
  without: AiWorkRoundChoice;
  spentUsd: number;
  turnLimitUsd: number;
  limits: AiWorkLimits;
  roundsLeft: number;
}

// ----- Ask POII (ADR-0020) ------------------------------------------------------------------------------

/** ADR-0020 §3: one message of a chat's request, as sent: its role and its words. */
export interface AiMessage {
  role: 'user' | 'assistant';
  text: string;
}

/** ADR-0020 §3 and §6: the whole request of a chat turn, in order: the system part, then every message. */
export interface AiChatRequest {
  system: string;
  messages: AiMessage[];
}

/** What a person previews or sends for a chat turn. The provider and tier are the chat's (ADR-0020 §7). */
export interface AiAskRequest {
  chatId: string;
  turnNo: number;
  /** ADR-0019: the caller's consent (`once` naming this chat, or `standing` naming the task `ask`); null asks every time. */
  consentId: string | null;
}

export type AiAskItemLabel = 'confirmed' | 'replaced' | 'candidate' | 'source';

/** One new item of a turn's request: its key, kind and label, and the record at the version sent or the passage's place. */
export interface AiAskItem {
  key: string;
  kind: 'record' | 'passage';
  label: AiAskItemLabel;
  recordId: string | null;
  recordVersionNo: number | null;
  sourceId: string | null;
  revisionId: string | null;
  startChar: number | null;
  endChar: number | null;
}

/** ADR-0020 §3: an earlier turn's parts that a request replaced by a fixed line (never send to AI now, or gone). */
export interface AiAskLeftOut {
  turnNo: number;
  itemKeys: string[];
  answer: boolean;
  message: boolean;
}

export interface AiAskPreview {
  previewId: string;
  chatId: string;
  turnNo: number;
  provider: AiProviderName;
  model: string;
  task: 'ask';
  tier: AiTier;
  defaultTier: AiTier;
  priceVersion: string;
  consentMode: AiConsentModeName;
  consentId: string | null;
  /** Exactly what the job sends, byte for byte, if nothing changes before it runs. */
  request: AiChatRequest;
  promptSha256: string;
  promptChars: number;
  /** The first turn whose messages the request sends; earlier ones were trimmed at the length limit. */
  historyFrom: number;
  leftOut: AiAskLeftOut[];
  /** This turn's new items, in key order. */
  items: AiAskItem[];
  /** True when the request sends at least one earlier turn. */
  hasHistory: boolean;
  inputTokensEstimate: number;
  maxOutputTokens: number;
  /** The upper estimate: the whole request at the cache-write price plus the whole output limit (ADR-0018 §4, §5). */
  estimatedCostUsd: number;
  remainingCapUsd: number;
  monthlyCapUsd: number;
  dailyCapUsd: number;
  remainingDailyCapUsd: number;
  expiresAt: Date;
}

/**
 * One item as a sent request held it, for the citation check (ADR-0020 §4): the text between its markers, and where a
 * quote in it maps back to. Items the request left out are not listed: nothing may cite them.
 */
export interface AiAskSentItem {
  key: string;
  kind: 'record' | 'passage';
  label: AiAskItemLabel;
  /** The item's text as sent. */
  text: string;
  /** A record at the version sent: its title and body there (a quote must occur in one of them). */
  record: { recordId: string; versionNo: number; kind: CandidateKind; title: string; body: string } | null;
  /**
   * A passage: its place, where its reader text starts in `text`, the map from the reader text back to the revision
   * (`segments`: offsets in the reader text, `from` in the revision), and the revision's text.
   */
  passage: {
    sourceId: string; revisionId: string; startChar: number; endChar: number; readerStart: number;
    segments: Array<{ at: number; from: number; length: number }>; revisionText: string;
  } | null;
  /**
   * ADR-0024 §7, a read of an earlier chat ("Work with a model"): its passage is the chat's text, and each block it sent,
   * by its characters in that revision, with what a quote from it is labelled: the person's words `earlier_message`, an
   * earlier answer `earlier_answer`, POII's own block null (never citable). A proposal never cites such an item.
   */
  chat?: { blocks: Array<{ start: number; end: number; label: 'earlier_answer' | 'earlier_message' | null }> };
}

/** The job's part of a turn, done: the call's outcome, the model's answer as returned (unchecked), and the cost. */
export interface AiAskSent {
  previewId: string;
  chatId: string;
  turnNo: number;
  provider: AiProviderName;
  model: string;
  tier: AiTier;
  consentMode: AiConsentModeName;
  consentId: string | null;
  promptSha256: string;
  outcome: AiOutcome;
  /** The model's answer text; data, checked before anything of it is shown or saved. Null when there is none. */
  answerText: string | null;
  /** Readable problems (provider errors, an early stop). Never contains request text. */
  errors: string[];
  /** Every item the request sent and did not leave out, by key: what the answer may cite. */
  items: AiAskSentItem[];
  usage: AiExecution['usage'];
  cost: AiReplyCost | null;
}

// ----- "Work with a model": the turn (ADR-0024 §2, §4, §11; §15 PR 4) ------------------------------------------------

/** ADR-0024 §4: the limits a turn runs under, as its preview's envelope names them. */
export interface AiWorkLimits {
  maxRounds: number;
  maxRequests: number;
  maxReadChars: number;
  maxInputChars: number;
  maxOutputTokens: number;
}

/** One attachment of a turn's message, as its first request sends it (ADR-0024 §6): whole, in part, or not sent. */
export interface AiWorkAttachmentRead {
  readKey: string | null;
  fileKey: string | null;
  sourceId: string;
  revisionId: string;
  outcome: 'whole' | 'part' | 'refused';
  reason: string | null;
  startChar: number | null;
  endChar: number | null;
  totalChars: number | null;
}

export interface AiWorkPreview {
  previewId: string;
  chatId: string;
  turnNo: number;
  provider: AiProviderName;
  model: string;
  task: 'work';
  tier: AiTier;
  defaultTier: AiTier;
  priceVersion: string;
  consentMode: AiConsentModeName;
  consentId: string | null;
  /** Exactly what the turn's first round sends, if nothing changes before the job runs. */
  request: AiWorkRequest;
  /** sha256 of the first request's canonical form (version `canonicalVersion`). */
  promptSha256: string;
  canonicalVersion: number;
  /** sha256 of everything the later rounds may be drawn from (ADR-0024 §11). */
  envelopeSha256: string;
  promptChars: number;
  historyFrom: number;
  /** The last earlier turn the request sends in its plain form; null when every earlier turn goes as sent. */
  historyPlainTo: number | null;
  leftOut: AiAskLeftOut[];
  attachments: AiWorkAttachmentRead[];
  inputTokensEstimate: number;
  maxOutputTokens: number;
  /** The first round's upper bound (ADR-0018 §4). */
  estimatedCostUsd: number;
  /** The turn's limit, reserved whole before its first call. */
  turnLimitUsd: number;
  limits: AiWorkLimits;
  remainingCapUsd: number;
  monthlyCapUsd: number;
  dailyCapUsd: number;
  remainingDailyCapUsd: number;
  expiresAt: Date;
}

/**
 * How a turn of the second mode ended: with the model's answer (unchecked), waiting for the person's check of the next
 * reads (ADR-0024 §3, "Ask every time"), stopped at a limit (`work_round_limit`, `work_turn_limit`), or failed (the
 * provider's outcome, or `ai_not_allowed`, `consent_required` … when a check refused the next round).
 */
export type AiWorkEnd = 'answer' | 'to_check' | 'stopped' | 'failed';

export interface AiWorkSent {
  previewId: string;
  chatId: string;
  turnNo: number;
  provider: AiProviderName;
  model: string;
  tier: AiTier;
  consentMode: AiConsentModeName;
  consentId: string | null;
  promptSha256: string;
  /** The version of the work instructions the turn was sent with: it says which answer format the model was given. */
  instructionsVersion: number;
  end: AiWorkEnd;
  /** The stop or failure code; null for an answer or a turn waiting for the person. */
  code: string | null;
  /** The model's answer text; data, checked before anything of it is shown or saved. */
  answerText: string | null;
  /** Readable problems (provider errors, an early stop). Never request text. */
  errors: string[];
  /** Everything the turn's requests sent and did not leave out, by key: what the answer may cite. */
  items: AiAskSentItem[];
  rounds: number;
  reads: { whole: number; part: number; refused: number; waiting: number };
  usage: AiExecution['usage'];
  cost: AiReplyCost | null;
}

// ----- provider clients (constructed only after disclosure has passed) -----------------------------

/** fetch, injected so tests can stub it. Never a global monkeypatch. */
export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

/** A candidate as returned by a provider, offsets relative to the DOCUMENT block of the sent text. */
export interface RawCandidate {
  kind: CandidateKind;
  title: string;
  body: string;
  startChar: number;
  endChar: number;
  quote: string;
}

/**
 * Tokens of one call as the provider reported them. `inputTokens` is the whole input, cached parts included;
 * `cacheReadTokens` and `cacheWriteTokens` are parts of it. `cacheWriteTokens` is null when the provider did not say how
 * much it wrote to its cache (pricing.ts then settles everything not read from it at the write price).
 */
export interface ReportedUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number | null;
}

/**
 * ADR-0021 §4: one organising suggestion as a provider returned it, every field present ("" where it does not apply):
 * a vocabulary reference (`L…`, `J…`, `F…`) or a new tag or mention, whether it is for the whole source or the passage,
 * the evidence passage (`P<ordinal>`), the quote copied from it and the model's own confidence.
 */
export interface RawOrganiseSuggestion {
  ref: string;
  newKind: string;
  newName: string;
  mentionType: string;
  on: string;
  passage: string;
  quote: string;
  confidence: number;
}

/**
 * The answer format a request asks for (ADR-0021 §11: the provider clients take the task's schema): the JSON schema sent
 * for structured output, its name, and the parser of the model's text answer, which never throws.
 */
export interface AiAnswerFormat {
  /** OpenAI's `text.format.name`. */
  name: string;
  schema: Record<string, unknown>;
  parse(text: string | null | undefined): ParsedAnswer;
}

export interface ParsedAnswer {
  candidates: RawCandidate[];
  suggestions: RawOrganiseSuggestion[];
  errors: string[];
  malformed: boolean;
}

export interface ProviderCallResult {
  outcome: AiOutcome;
  candidates: RawCandidate[];
  /** ADR-0021: the suggestions of an organising answer; absent or empty for finding decisions. */
  suggestions?: RawOrganiseSuggestion[];
  errors: string[];
  /** Usage as the provider reported it; null when the provider reported none. */
  usage: ReportedUsage | null;
  httpStatus: number | null;
  /** True when the provider answered non-2xx with its error envelope (rejected, nothing generated or billed). */
  notBilled: boolean;
  /**
   * True when the provider stopped before the answer was complete (the output limit, or another early stop), even when
   * what it wrote parsed. ADR-0018 §6: such an answer is never stored for reuse.
   */
  stoppedEarly: boolean;
}

/**
 * ADR-0020 §6: the result of `answer`, as `ProviderCallResult` with the answer's text in place of candidates. `outcome`
 * is `ok` when the provider answered (its text is parsed and checked by the caller), `truncated` when it stopped at the
 * output limit, or the provider's refusal or failure.
 */
export interface ProviderAnswerResult {
  outcome: AiOutcome;
  text: string | null;
  errors: string[];
  usage: ReportedUsage | null;
  httpStatus: number | null;
  notBilled: boolean;
  stoppedEarly: boolean;
}

// ----- "Work with a model" (ADR-0024 §2, §11): the model asks POII to read --------------------------------------------
// One round is one provider call. The model's reply either asks to read (one or more tool requests) or answers. POII
// runs every read itself (nothing runs at the provider) and sends the results back in the next round, with the reply as
// received in front of them. These types are the provider-neutral form; each client renders them the same way every time.

/**
 * ADR-0024 §2: one read request POII runs itself, as every request of a chat defines it (`WORK_TOOLS`, apps/api/src/ai/
 * work-tools.ts): its name, what it does, and the JSON schema of its arguments: an object, every property required and no
 * others, so both providers' strict modes take it as it is.
 */
export interface AiToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

/**
 * ADR-0024 §11: the model's reply to one round, as received. Opaque: `items` are the provider's own content exactly as
 * parsed from its response (Anthropic: the message's `content` blocks, `thinking` and `redacted_thinking` included;
 * OpenAI: the response's `output` items, `reasoning` included), and they go back unchanged in every later request that
 * sends this round. POII never shows, searches or edits the reasoning in them. A reply is sent back only to the provider
 * and model that wrote it: another model cannot read the first one's reasoning items, so a chat whose model changed sends
 * its earlier turns plain (§8).
 */
export interface AiProviderReply {
  provider: AiProviderName;
  model: string;
  items: unknown[];
}

/** ADR-0024 §2: one read request of a reply, in the order asked. The name and the arguments are data: POII checks both. */
export interface AiToolCall {
  /** The provider's id of the request (Anthropic `tool_use.id`, OpenAI `call_id`); its result names it. */
  callId: string;
  name: string;
  /** The arguments as a JSON object; null when what the model wrote is not one (the request was not understood). */
  arguments: Record<string, unknown> | null;
}

/** ADR-0024 §2: POII's answer to one read request: what was read, wrapped as data, or one of the fixed lines. */
export interface AiToolResult {
  callId: string;
  text: string;
}

/**
 * One message of a work request, in order (ADR-0024 §11). `user` and `assistant` are text: the person's message (its
 * attachments, "Your own instructions" and words, already wrapped by POII) and, for an earlier turn sent plain, its
 * message and answer. `reply` is a round's reply as received; `results` follows it with one result per read request of
 * that reply, in the order asked, then POII's own note (outside the data markers) when there is one.
 */
export type AiWorkMessage =
  | { kind: 'user'; text: string }
  | { kind: 'assistant'; text: string }
  | { kind: 'reply'; reply: AiProviderReply }
  | { kind: 'results'; results: AiToolResult[]; note: string | null };

/**
 * ADR-0024 §11: the whole request of one round, in the order each provider caches it: the tool definitions, the
 * instructions, then every message. The definitions and the instructions are the same bytes in every request of a chat.
 */
export interface AiWorkRequest {
  tools: AiToolDefinition[];
  instructions: string;
  messages: AiWorkMessage[];
}

/**
 * The result of one round (`work`). `outcome` `ok` with `toolCalls` is a reply that asks to read (the round ended with
 * reads; `text` is null, and whatever the model wrote beside its requests stays inside `reply`); `ok` without them is the
 * answer, its text returned unchecked. `truncated` stopped at the output limit: no request of it is answered. `malformed`
 * also covers a request POII could not render (then `httpStatus` is null, `notBilled` true and nothing was sent).
 */
export interface ProviderWorkResult {
  outcome: AiOutcome;
  /** The reply as received, to be sent back unchanged; null when the provider returned no message. */
  reply: AiProviderReply | null;
  toolCalls: AiToolCall[];
  text: string | null;
  errors: string[];
  usage: ReportedUsage | null;
  httpStatus: number | null;
  notBilled: boolean;
  stoppedEarly: boolean;
}

export interface AiProviderClient {
  readonly provider: AiProviderName;
  readonly model: string;
  /**
   * Sends `promptText` as the only user message and parses the structured answer in `format` (the candidates of finding
   * decisions when left out). Never throws.
   */
  extract(promptText: string, options: { maxOutputTokens: number; timeoutMs: number; format?: AiAnswerFormat }): Promise<ProviderCallResult>;
  /**
   * ADR-0020 §6: sends a multi-turn request (the system part, then the messages, in order) with a JSON schema for the
   * answer; with `cache`, the provider may cache the request's beginning (ADR-0018 §5). No streaming. Never throws.
   */
  answer(request: AiChatRequest, options: { maxOutputTokens: number; timeoutMs: number; schema: object; cache: boolean }): Promise<ProviderAnswerResult>;
  /**
   * ADR-0024 §2 and §11: one round of a "Work with a model" turn: the definitions, the instructions and the messages in
   * order, with the JSON schema of the answer; `tool_choice` stays `auto`, so the model may ask to read (several requests
   * at once allowed) or answer. With `cache`, the provider may cache the request's beginning (ADR-0018 §5). Every earlier
   * reply goes back exactly as received. No streaming. Never throws.
   */
  work(request: AiWorkRequest, options: { maxOutputTokens: number; timeoutMs: number; schema: object; cache: boolean }): Promise<ProviderWorkResult>;
}
