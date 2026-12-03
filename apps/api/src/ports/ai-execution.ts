// AI-execution port (ADR-0007). Every AI action is two steps: `preview` returns exactly the text that would
// be sent, the provider, the model and the estimated cost; `execute` sends only that previewed text, bound
// by a preview id that expires. Adapters: `off` (default, manual only) and the gated provider execution
// (apps/api/src/ai/execution.ts) that wraps the Anthropic and OpenAI provider clients.
// The manual journey never depends on this port.
import type { RequestContext } from '../common/request-context.js';

export const aiProviderNames = ['anthropic', 'openai'] as const;
export type AiProviderName = (typeof aiProviderNames)[number];

export const candidateKinds = ['fact', 'requirement', 'decision', 'question'] as const;
export type CandidateKind = (typeof candidateKinds)[number];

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
}

export interface AiPreview {
  previewId: string;
  provider: AiProviderName;
  model: string;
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

export interface AiExecution {
  previewId: string;
  provider: AiProviderName;
  model: string;
  sourceId: string;
  revisionId: string;
  promptSha256: string;
  outcome: AiOutcome;
  candidates: ExtractedCandidate[];
  /** Readable problems: malformed output, dropped candidates, provider errors. Never contains prompt text. */
  errors: string[];
  usage: { inputTokens: number | null; outputTokens: number | null; reservedUsd: number; costUsd: number; reconciled: boolean };
}

export interface AiProviderStatus {
  provider: AiProviderName;
  configured: boolean;
  model: string;
  /** Why the provider cannot be used, when it is not configured. */
  reason: string | null;
  /** The caps in force (stored by the owner, or the setting); see GET /v1/ai/caps for which. */
  monthlyCapUsd: number;
  dailyCapUsd: number;
  pricing: { inputUsdPerMTok: number; outputUsdPerMTok: number } | null;
}

export interface AiStatusInfo {
  enabled: boolean;
  defaultProvider: AiProviderName | null;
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
  execute(ctx: RequestContext, previewId: string): Promise<AiExecution>;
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

export interface ProviderCallResult {
  outcome: AiOutcome;
  candidates: RawCandidate[];
  errors: string[];
  /** Usage as the provider reported it; null when the provider reported none. */
  usage: { inputTokens: number; outputTokens: number } | null;
  httpStatus: number | null;
  /** True when the provider answered non-2xx with its error envelope (rejected, nothing generated or billed). */
  notBilled: boolean;
}

export interface AiProviderClient {
  readonly provider: AiProviderName;
  readonly model: string;
  /** Sends `promptText` as the only user message and parses the structured candidates. Never throws. */
  extract(promptText: string, options: { maxOutputTokens: number; timeoutMs: number }): Promise<ProviderCallResult>;
}
