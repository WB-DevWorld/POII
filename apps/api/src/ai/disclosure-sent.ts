// ADR-0019 §6: "What was sent", on every reply and in every mode. The reply carries no prompt text; this view rebuilds the
// single user message from what is stored and immutable (the source revision, the span, each context record at the
// version sent, and the instructions' version) and shows it only when its sha256 equals the one stored in `ai_preview`
// and `ai_usage`. All or nothing: a view never shows part of a request.
//
// Disclosure runs again on every view, before anything is rebuilt (discloseForAi, the same check as both steps of a
// send). When anything fails, only what the ledger still holds is given (when, to which provider and model, under which
// mode and consent, the cost and the sha256) with one reason: `never_send` (the source or a record in the request is now
// never send to AI), `not_held` (the preview, the source, a record or a record's version is gone; previews go with their
// source and are never in a backup) or `changed` (the rebuilt text does not match). It never reads the request-text log,
// so it works the same whether the owner turned that on or not. Capability `read`; it answers with AI off.
//
// ADR-0020 §3 and §8, an Ask POII turn (task `ask`): the whole request, the system part and every message, history
// included, rebuilt from the chat's revisions, the material rows and the preview's `history_from` and `left_out`
// (ask-request.ts rebuildAsk, which runs disclosure on everything it holds: the chat's own flag, every item, every
// earlier answer and every message). A withheld answer in its history, or anything else it holds that is never send to AI
// now, gives `never_send`: nothing of it is shown. `promptText` is null for a chat; `system` and `messages` carry it.
//
// ADR-0021, organising: the same view, rebuilt from the preview's `task_input` (organise.ts): disclosure first (the
// source, and every name the request holds, withheld names included: `never_send`), then the passages from the
// immutable revision and the names as they are now. A name renamed since reads `changed`; one gone reads `not_held`.
import type { AiSentUnavailableReason, AiSentView } from '@poii/contracts';
import { and, desc, eq, inArray, lte } from 'drizzle-orm';
import { AppError, notFound } from '../common/errors.js';
import { iso, sha256Hex } from '../common/util.js';
import { aiPreview, aiUsage, recordVersion } from '../db/schema/index.js';
import type { Exec } from '../db/types.js';
import type { AiChatRequest, CandidateKind } from '../ports/ai-execution.js';
import { askRequestSha256, AskRebuildError, rebuildAsk } from './ask-request.js';
import { usageCost } from './caps.js';
import { assertOrganiseAllowed, discloseForAi, neverSendRecordIds, type DisclosedMaterial } from './disclosure.js';
import { organiseTaskInput, OrganiseUnavailable, rebuildOrganise } from './organise.js';
import { microToUsd } from './pricing.js';
import { buildPrompt, knownInstructionsVersion, knownOrganiseVersion, type ContextRecord } from './prompt.js';

type PreviewRow = typeof aiPreview.$inferSelect;

/** Previews made before the instructions had a version used version 1 (prompt.ts). */
const LEGACY_INSTRUCTIONS_VERSION = 1;

class Unavailable extends Error {
  constructor(readonly reason: AiSentUnavailableReason) {
    super(reason);
  }
}

/** Disclosure before anything is rebuilt: the same check as both steps of a send, with no limit on the span's length. */
async function disclose(exec: Exec, workspaceId: string, preview: PreviewRow): Promise<DisclosedMaterial> {
  try {
    return await discloseForAi(exec, {
      workspaceId, sourceId: preview.sourceId, revisionId: preview.revisionId, startChar: preview.startChar, endChar: preview.endChar,
      recordIds: preview.recordIds,
    }, Number.MAX_SAFE_INTEGER);
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    if (error.code === 'ai_not_allowed') throw new Unavailable('never_send');
    if (error.code === 'not_found') {
      // Never-send comes first: a record that is gone does not hide one that is now never send to AI.
      if ((await neverSendRecordIds(exec, preview.recordIds)).size) throw new Unavailable('never_send');
      throw new Unavailable('not_held');
    }
    throw new Unavailable('changed');
  }
}

/**
 * Each context record as it was sent: the `record_version` snapshot at the version the preview recorded. A preview made
 * before versions were recorded takes each record's newest version from before the preview (the text then has to match
 * the sha256 as well, or nothing is shown).
 */
async function recordsAsSent(exec: Exec, preview: PreviewRow): Promise<ContextRecord[]> {
  if (!preview.recordIds.length) return [];
  const versions = preview.recordVersions;
  if (versions && (versions.length !== preview.recordIds.length || versions.some((v, i) => v.id !== preview.recordIds[i]))) {
    throw new Unavailable('changed');
  }
  const rows = await exec.select({ recordId: recordVersion.recordId, versionNo: recordVersion.versionNo, snapshot: recordVersion.snapshot })
    .from(recordVersion)
    .where(and(
      inArray(recordVersion.recordId, preview.recordIds),
      ...(versions ? [] : [lte(recordVersion.changedAt, preview.createdAt)]),
    ))
    .orderBy(desc(recordVersion.versionNo));
  return preview.recordIds.map((id, i) => {
    const wanted = versions?.[i]?.versionNo;
    const row = rows.find(r => r.recordId === id && (wanted === undefined || r.versionNo === wanted));
    if (!row) throw new Unavailable('not_held');
    const snapshot = row.snapshot as { kind?: unknown; title?: unknown; body?: unknown };
    if (typeof snapshot.kind !== 'string' || typeof snapshot.title !== 'string' || typeof snapshot.body !== 'string') {
      throw new Unavailable('changed');
    }
    return { kind: snapshot.kind as CandidateKind, title: snapshot.title, body: snapshot.body };
  });
}

/** What the view shows of the request besides its text: its span and the context records. */
interface Shown {
  promptText: string;
  material: Pick<DisclosedMaterial, 'revisionId' | 'startChar' | 'endChar' | 'recordIds'> & { source: { id: string } };
}

/** An organising request, rebuilt (ADR-0021): never-send first, then the text from `task_input`. */
async function rebuildOrganising(exec: Exec, workspaceId: string, preview: PreviewRow, ledgerSha256: string): Promise<Shown> {
  const input = organiseTaskInput(preview.taskInput);
  try {
    await assertOrganiseAllowed(exec, workspaceId, preview.sourceId, input ?? undefined);
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    throw new Unavailable(error.code === 'ai_not_allowed' ? 'never_send' : 'not_held');
  }
  const version = preview.instructionsVersion ?? LEGACY_INSTRUCTIONS_VERSION;
  if (!input || !knownOrganiseVersion(version)) throw new Unavailable('changed');
  let promptText: string;
  try {
    promptText = (await rebuildOrganise(exec, workspaceId, preview.sourceId, preview.revisionId, input, version)).promptText;
  } catch (error) {
    if (!(error instanceof OrganiseUnavailable)) throw error;
    throw new Unavailable(error.reason);
  }
  const sha = sha256Hex(promptText);
  if (sha !== preview.promptSha256 || sha !== ledgerSha256) throw new Unavailable('changed');
  return {
    promptText,
    material: { source: { id: preview.sourceId }, revisionId: preview.revisionId, startChar: preview.startChar, endChar: preview.endChar, recordIds: [] },
  };
}

/** The exact text that was sent, or the reason it cannot be shown. */
async function rebuild(exec: Exec, workspaceId: string, preview: PreviewRow | undefined, ledgerSha256: string): Promise<Shown> {
  if (!preview) throw new Unavailable('not_held');
  if (preview.task === 'organise') return rebuildOrganising(exec, workspaceId, preview, ledgerSha256);
  const material = await disclose(exec, workspaceId, preview);
  const records = await recordsAsSent(exec, preview);
  const version = preview.instructionsVersion ?? LEGACY_INSTRUCTIONS_VERSION;
  if (!knownInstructionsVersion(version)) throw new Unavailable('changed');
  const promptText = buildPrompt(material.documentText, records, version);
  const sha = sha256Hex(promptText);
  if (sha !== preview.promptSha256 || sha !== ledgerSha256) throw new Unavailable('changed');
  return { promptText, material };
}

/** ADR-0020 §3: a chat turn's whole request as it was sent, or the reason it cannot be shown. */
async function rebuildChat(exec: Exec, workspaceId: string, preview: PreviewRow | undefined, ledgerSha256: string): Promise<AiChatRequest> {
  if (!preview) throw new Unavailable('not_held');
  let request: AiChatRequest;
  try {
    request = (await rebuildAsk(exec, workspaceId, preview)).request;
  } catch (error) {
    if (error instanceof AskRebuildError) throw new Unavailable(error.reason);
    throw error;
  }
  const sha = askRequestSha256(request);
  if (sha !== preview.promptSha256 || sha !== ledgerSha256) throw new Unavailable('changed');
  return request;
}

/**
 * `GET /v1/ai/sent/:previewId`: what was sent with this preview, for the request's workspace. 404 when nothing was sent
 * with it (no ledger row): an unused preview has its own endpoint, `GET /v1/ai/previews/:id`.
 */
export async function sentView(exec: Exec, workspaceId: string, previewId: string): Promise<AiSentView> {
  const usage = (await exec.select().from(aiUsage)
    .where(and(eq(aiUsage.previewId, previewId), eq(aiUsage.workspaceId, workspaceId)))
    .orderBy(aiUsage.createdAt).limit(1))[0];
  if (!usage) throw notFound('Sent AI request');
  const preview = (await exec.select().from(aiPreview)
    .where(and(eq(aiPreview.id, previewId), eq(aiPreview.workspaceId, workspaceId))))[0];

  const isChat = (usage.task ?? preview?.task) === 'ask';
  let shown: Shown | null = null;
  let chatRequest: AiChatRequest | null = null;
  let unavailableReason: AiSentUnavailableReason | null = null;
  try {
    // ADR-0024 §15: what a turn of "Work with a model" sent, round by round, is shown from PR 6 on; until then it is not
    // rebuilt here (never as a document task's prompt).
    if ((usage.task ?? preview?.task) === 'work') throw new Unavailable('not_held');
    if (isChat) chatRequest = await rebuildChat(exec, workspaceId, preview, usage.promptSha256);
    else shown = await rebuild(exec, workspaceId, preview, usage.promptSha256);
  } catch (error) {
    if (!(error instanceof Unavailable)) throw error;
    unavailableReason = error.reason;
  }
  const cost = usageCost(usage);
  // A chat's material: the chat (its source) and the person's message (its revision and span); the items are its
  // `chat_material` rows (the turn's view lists them).
  const chatPart = isChat
    ? {
      system: chatRequest?.system ?? null, messages: chatRequest?.messages ?? null,
      sourceId: chatRequest && preview ? preview.sourceId : null, revisionId: chatRequest && preview ? preview.revisionId : null,
      startChar: chatRequest && preview ? preview.startChar : null, endChar: chatRequest && preview ? preview.endChar : null,
    }
    : null;
  return {
    previewId,
    sentAt: iso(usage.createdAt),
    provider: usage.provider as AiSentView['provider'],
    model: usage.model,
    task: (usage.task ?? preview?.task ?? null) as AiSentView['task'],
    tier: (usage.tier ?? preview?.tier ?? null) as AiSentView['tier'],
    consentMode: usage.consentMode as AiSentView['consentMode'],
    consentId: usage.consentId,
    promptSha256: usage.promptSha256,
    promptChars: preview?.promptChars ?? null,
    costUsd: microToUsd(cost.micro),
    basis: cost.basis,
    outcome: (usage.outcome ?? null) as AiSentView['outcome'],
    promptText: shown?.promptText ?? null,
    unavailableReason,
    sourceId: shown ? shown.material.source.id : null,
    revisionId: shown ? shown.material.revisionId : null,
    startChar: shown ? shown.material.startChar : null,
    endChar: shown ? shown.material.endChar : null,
    recordIds: shown ? shown.material.recordIds : [],
    ...chatPart,
    instructionsVersion: preview ? preview.instructionsVersion ?? LEGACY_INSTRUCTIONS_VERSION : null,
    maxOutputTokens: preview?.maxOutputTokens ?? null,
  };
}
