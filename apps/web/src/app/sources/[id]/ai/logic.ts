// #13 AI: pure helpers for the per-action AI preview page (unit-tested in test/ai.test.ts).
import type { AiProvider, AiTask, AiTier } from '@poii/contracts';
import { API_LONG_TIMEOUT_MS } from '../../../../lib/timeouts';

// Money and limits are shared with the AI spending page (ADR-0015 §11).
export { capWarning, formatUsd, wouldExceedCap } from '../../../../lib/ai-spending';

export type AiAvailability = 'never_send' | 'off' | 'on';

/** Never-send wins over everything: the page never offers AI for such a source (the API refuses it anyway). */
export function aiAvailability(sourceAiAllowed: boolean, aiEnabled: boolean): AiAvailability {
  if (!sourceAiAllowed) return 'never_send';
  return aiEnabled ? 'on' : 'off';
}

/** This page's one task (ADR-0018): finding decisions in a span of the source. */
export const PAGE_TASK: AiTask = 'find_decisions';

export type PreviewBody = { sourceId: string; task: AiTask; provider?: AiProvider; tier?: AiTier; startChar?: number; endChar?: number };

const field = (fd: FormData, name: string): string => {
  const value = fd.get(name);
  return typeof value === 'string' ? value.trim() : '';
};

/**
 * Reads the preview form: provider and model tier (both optional: the API takes the default provider and the task's
 * own tier) and an optional span given as both offsets or neither. The task is always this page's.
 */
export function parsePreviewForm(fd: FormData): { ok: true; body: PreviewBody } | { ok: false; message: string } {
  const sourceId = field(fd, 'sourceId');
  if (!sourceId) return { ok: false, message: 'The source is missing.' };
  const body: PreviewBody = { sourceId, task: PAGE_TASK };
  const provider = field(fd, 'provider');
  if (provider) {
    if (provider !== 'anthropic' && provider !== 'openai') return { ok: false, message: 'Choose a configured provider.' };
    body.provider = provider;
  }
  const tier = field(fd, 'tier');
  if (tier) {
    if (tier !== 'small' && tier !== 'mid' && tier !== 'top') return { ok: false, message: 'Choose Quick, Standard or Most capable.' };
    body.tier = tier;
  }
  const start = field(fd, 'startChar');
  const end = field(fd, 'endChar');
  if (start || end) {
    if (!/^\d+$/.test(start) || !/^\d+$/.test(end)) {
      return { ok: false, message: 'Give both positions as whole numbers, or leave both empty to send the whole source.' };
    }
    const s = Number(start);
    const e = Number(end);
    if (e <= s) return { ok: false, message: 'The end position must be after the start position.' };
    body.startChar = s;
    body.endChar = e;
  }
  return { ok: true, body };
}

/** Plain-language explanations for the AI error codes; null when the API's own message is enough. */
export function explainAiCode(code: string): string | null {
  switch (code) {
    case 'ai_disabled':
      return 'AI is off on this POII instance. Nothing was sent. Add the record by hand: select the passage on the source and save it for review.';
    case 'ai_not_allowed':
      return 'This source, or a record quoting a source marked Never send to AI, may never be sent to an AI provider. Nothing was sent.';
    case 'cap_reached':
      return "This provider's daily or monthly spending limit is reached, or this action would go over it. Nothing was sent. Adding records by hand keeps working.";
    case 'preview_expired':
      return 'This preview has expired. Prepare a new one; nothing was sent.';
    case 'preview_used':
      return 'This preview was already sent once. Prepare a new one to send again.';
    case 'preview_stale':
      return 'Something in the previewed material, the provider settings or the price table changed since the preview. Prepare a new one; nothing was sent.';
    case 'span_too_large':
      return 'The selected text is too long for one AI action. Nothing was sent. Choose a shorter part of the source.';
    case 'provider_unavailable':
      return 'That provider is not set up on this POII instance. Nothing was sent.';
    case 'tier_unavailable':
      // ADR-0018 §3: POII never moves a request to another model by itself; the person chooses again.
      return 'That model is not set up for this provider on this POII instance, so nothing was sent and no other model was used. ' +
        'Choose another model or provider, or ask the owner to set a model with a price for it.';
    case 'api_timeout':
      // ADR-0015 §8: behind the Cloudflare proxy the page stops waiting before the proxy does; the API does not stop.
      return `The text was sent, but the provider had not answered within ${API_LONG_TIMEOUT_MS / 1000} seconds. POII keeps waiting for it: ` +
        'the candidates it proposes are saved and appear under Records as awaiting review, and the cost is recorded either way. ' +
        'This preview cannot be sent again.';
    default:
      return null;
  }
}

export const aiPageHref = (sourceId: string, params: Record<string, string | number | undefined> = {}): string => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== '') search.set(key, String(value));
  const text = search.toString();
  return `/sources/${encodeURIComponent(sourceId)}/ai${text ? `?${text}` : ''}`;
};

/** The manual path for the same span: the source page with the span highlighted and the candidate form ready. */
export const manualPathHref = (sourceId: string, startChar?: number, endChar?: number): string =>
  startChar !== undefined && endChar !== undefined
    ? `/sources/${encodeURIComponent(sourceId)}?start=${startChar}&end=${endChar}#span`
    : `/sources/${encodeURIComponent(sourceId)}`;
