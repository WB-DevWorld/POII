'use server';

// Server actions: every write goes to the API over HTTP. Successful actions redirect; failures come back
// as readable problems (API error code and message) for the form to show.
import { redirect } from 'next/navigation';
import type {
  ActorView,
  ContextPackResponse,
  CreateRecordRequest,
  EvidenceInput,
  RecordDetail,
  SourceView,
  UpdateRecordRequest,
} from '@poii/contracts';
import { lifecycleStatuses, recordKinds, reviewStates, statedRoles, statementModes, timeStatuses } from '@poii/contracts';
import type { ActionState } from '@/lib/action-state';
import { apiJson, toProblem, type Problem } from '@/lib/api';
import { API_LONG_TIMEOUT_MS } from '@/lib/timeouts';
import { isoFromInput, parseConflictLines, type TimeConflictValue } from '@/lib/format';
import { guessMediaType, looksBinary } from '@/lib/upload';
import { SAMPLE_CONVERSATION, SAMPLE_DECISION, SAMPLE_TITLE, sampleSpan } from '@/lib/sample';

class InputProblem extends Error {
  constructor(message: string) {
    super(message);
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const fail = (problem: Problem): ActionState => ({ ok: false, problem });
const invalid = (message: string): ActionState => fail({ code: 'invalid_input', message });
const failure = (error: unknown): ActionState =>
  error instanceof InputProblem ? invalid(error.message) : fail(toProblem(error));

const text = (fd: FormData, name: string): string => {
  const value = fd.get(name);
  return typeof value === 'string' ? value : '';
};
const trimmed = (fd: FormData, name: string) => text(fd, name).trim();

function oneOf<T extends string>(value: string, allowed: readonly T[], label: string): T {
  if ((allowed as readonly string[]).includes(value)) return value as T;
  throw new InputProblem(`Choose a valid ${label}.`);
}

function allOf<T extends string>(fd: FormData, name: string, allowed: readonly T[]): T[] {
  return fd
    .getAll(name)
    .filter((v): v is string => typeof v === 'string')
    .filter((v): v is T => (allowed as readonly string[]).includes(v));
}

function int(fd: FormData, name: string, label: string): number {
  const raw = trimmed(fd, name);
  if (!/^\d+$/.test(raw)) throw new InputProblem(`${label} must be a whole number.`);
  return Number(raw);
}

async function readUpload(fd: FormData, name: string): Promise<{ content: string; fileName: string; mediaType: string } | null> {
  const file = fd.get(name);
  if (!file || typeof file === 'string' || file.size === 0) return null;
  const content = await file.text();
  if (looksBinary(content)) throw new InputProblem('Only text or Markdown files can be imported.');
  return { content, fileName: file.name, mediaType: guessMediaType(file.name, file.type) };
}

// ----- actors -----------------------------------------------------------------------------------

/** Resolves the stated-by actor: an existing id, none, or a person/assistant added inline. */
async function statedByFrom(fd: FormData): Promise<string | null | undefined> {
  const newName = trimmed(fd, 'newActorName');
  if (newName) {
    const kind = oneOf(trimmed(fd, 'newActorKind') || 'person', ['person', 'ai_assistant'] as const, 'actor kind');
    const actor = await apiJson<ActorView>('/v1/actors', { method: 'POST', body: { kind, displayName: newName, details: {} } });
    return actor.id;
  }
  if (!fd.has('statedByActorId')) return undefined;
  const id = trimmed(fd, 'statedByActorId');
  return id ? id : null;
}

// ----- times ------------------------------------------------------------------------------------

type TimeFields = Pick<
  UpdateRecordRequest,
  'effectiveAt' | 'effectiveAtStatus' | 'observedAt' | 'observedAtStatus' | 'timeConflicts'
>;

function timeField(fd: FormData, field: 'effective' | 'observed', conflicts: TimeConflictValue[]) {
  const statusName = `${field}AtStatus`;
  if (!fd.has(statusName)) return undefined;
  const status = oneOf(trimmed(fd, statusName), timeStatuses, `${field} time status`);
  const label = field === 'effective' ? 'Effective time' : 'Observed time';
  if (status === 'known') {
    const iso = isoFromInput(trimmed(fd, `${field}At`));
    if (!iso) throw new InputProblem(`${label} is marked known: enter a date (UTC), or choose unknown.`);
    return { at: iso, status };
  }
  if (status === 'conflicting') {
    // The sources the form listed under the box, in the order of their numbers.
    const offered = fd.getAll(`${field}ConflictSource`).map(v => (typeof v === 'string' ? v : ''));
    if (offered.some(id => !UUID.test(id))) throw new InputProblem('Reload the page and try again.');
    const parsed = parseConflictLines(text(fd, `${field}Conflicts`), offered);
    if (parsed.unknownSource.length) {
      throw new InputProblem(
        offered.length === 1
          ? `${label}: "${parsed.unknownSource[0]}" names a source that is not listed. Only [1] is listed under the box.`
          : `${label}: "${parsed.unknownSource[0]}" names a source that is not listed. Use a number from [1] to [${offered.length}], as listed under the box.`,
      );
    }
    if (parsed.invalid.length) {
      throw new InputProblem(
        `${label}: could not read "${parsed.invalid[0]}". Use one "YYYY-MM-DD HH:MM note" per line, or "no date note" for a value without a date.`,
      );
    }
    if (parsed.conflicts.length < 2) throw new InputProblem(`${label} is marked conflicting: list at least two competing values, one per line.`);
    for (const c of parsed.conflicts) conflicts.push({ ...c, note: c.note ? `${field}: ${c.note}` : field });
    return { at: null, status };
  }
  return { at: null, status };
}

function timesFrom(fd: FormData): TimeFields {
  const conflicts: TimeConflictValue[] = [];
  const out: TimeFields = {};
  const effective = timeField(fd, 'effective', conflicts);
  const observed = timeField(fd, 'observed', conflicts);
  if (effective) {
    out.effectiveAt = effective.at;
    out.effectiveAtStatus = effective.status;
  }
  if (observed) {
    out.observedAt = observed.at;
    out.observedAtStatus = observed.status;
  }
  if (effective || observed) out.timeConflicts = conflicts.length ? conflicts : null;
  return out;
}

// ----- sources ----------------------------------------------------------------------------------

export async function createSourceAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  let source: SourceView;
  try {
    const upload = await readUpload(fd, 'file');
    // A textarea cannot carry the clipboard's original line endings (browsers submit CRLF), so pasted text is
    // stored with LF. Uploaded files are stored byte-for-byte as read.
    const pasted = text(fd, 'content').replace(/\r\n?/g, '\n');
    const content = upload?.content ?? pasted;
    if (!content.trim()) throw new InputProblem('Paste some text or choose a file.');
    const title = trimmed(fd, 'title') || upload?.fileName || '';
    if (!title) throw new InputProblem('Give the source a title.');
    const origin: Record<string, string> = {};
    for (const key of ['platform', 'url', 'conversationId'] as const) {
      const value = trimmed(fd, key);
      if (value) origin[key] = value;
    }
    source = await apiJson<SourceView>('/v1/sources', {
      method: 'POST',
      body: {
        title,
        kind: upload ? 'upload' : 'paste',
        content,
        mediaType: upload?.mediaType ?? (trimmed(fd, 'mediaType') || 'text/markdown'),
        ...(upload ? { fileName: upload.fileName } : {}),
        origin,
        aiAllowed: fd.get('neverSendToAi') !== 'on',
      },
    });
  } catch (error) {
    return failure(error);
  }
  const notice = source.neverSendTightened ? 'deduplicated-never-send' : source.deduplicated ? 'deduplicated' : 'created';
  redirect(`/sources/${source.id}?notice=${notice}`);
}

/**
 * ADR-0015 §3, the Start screen of an empty workspace: bring in the made-up sample conversation (lib/sample.ts)
 * with one suggestion already marked, and open it for reading. Bringing it in again changes nothing.
 */
export async function createSampleAction(_state: ActionState, _fd: FormData): Promise<ActionState> {
  let sourceId: string;
  try {
    const source = await apiJson<SourceView>('/v1/sources', {
      method: 'POST',
      body: { title: SAMPLE_TITLE, kind: 'paste', content: SAMPLE_CONVERSATION, mediaType: 'text/markdown', origin: { sample: true } },
    });
    sourceId = source.id;
    if (!source.deduplicated) {
      await apiJson<RecordDetail>('/v1/records', {
        method: 'POST',
        body: {
          kind: 'decision',
          title: 'Run the nightly backup at 02:30 UTC',
          statementMode: 'quoted',
          statedRole: 'unknown',
          evidence: [{ sourceId: source.id, ...sampleSpan(SAMPLE_DECISION) }],
        },
      });
    }
  } catch (error) {
    return failure(error);
  }
  redirect(`/sources/${sourceId}/read?notice=sample`);
}

export async function addRevisionAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const id = trimmed(fd, 'sourceId');
  try {
    const upload = await readUpload(fd, 'file');
    const content = upload?.content ?? text(fd, 'content').replace(/\r\n?/g, '\n');
    if (!content.trim()) throw new InputProblem('Paste the new content or choose a file.');
    const note = trimmed(fd, 'note');
    await apiJson(`/v1/sources/${id}/revisions`, { method: 'POST', body: { content, ...(note ? { note } : {}) } });
  } catch (error) {
    return failure(error);
  }
  redirect(`/sources/${id}?notice=revision`);
}

export async function updateSourceAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const id = trimmed(fd, 'sourceId');
  const body: Record<string, unknown> = {};
  if (fd.has('aiAllowed')) body.aiAllowed = trimmed(fd, 'aiAllowed') === 'true';
  if (fd.has('archived')) body.archived = trimmed(fd, 'archived') === 'true';
  if (fd.has('title')) body.title = trimmed(fd, 'title');
  try {
    await apiJson(`/v1/sources/${id}`, { method: 'PATCH', body });
  } catch (error) {
    return failure(error);
  }
  redirect(`/sources/${id}?notice=updated`);
}

export async function deleteSourceAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const id = trimmed(fd, 'sourceId');
  if (fd.get('confirmDelete') !== 'on') return invalid('Tick the box to confirm the deletion.');
  try {
    const reason = trimmed(fd, 'reason');
    await apiJson(`/v1/sources/${id}`, { method: 'DELETE', body: reason ? { reason } : {} });
  } catch (error) {
    return failure(error);
  }
  redirect('/sources?notice=deleted');
}

// ----- records ----------------------------------------------------------------------------------

/**
 * ADR-0015 §3: an action taken in the reading view goes back there, to the same mark, with its notice. The form
 * names the source (`readSource`) and optionally the revision and the mark; only ids are accepted, so the
 * redirect can only ever lead to a reading page. Null when the form did not come from the reading view.
 */
function readingReturn(fd: FormData, notice: string, mark?: string | null): string | null {
  const source = trimmed(fd, 'readSource');
  if (!source || !UUID.test(source)) return null;
  const query = new URLSearchParams();
  const revision = trimmed(fd, 'readRevision');
  if (revision && UUID.test(revision)) query.set('revision', revision);
  const target = mark ?? trimmed(fd, 'readMark');
  if (target && UUID.test(target)) query.set('mark', target);
  const review = trimmed(fd, 'readReview'); // ADR-0015 §4: back into the import review queue
  if (review && UUID.test(review)) query.set('review', review);
  query.set('notice', notice);
  return `/sources/${source}/read?${query.toString()}${target && UUID.test(target) ? `#mark-${target}` : ''}`;
}

function evidenceFrom(fd: FormData): EvidenceInput[] {
  const evidence: EvidenceInput[] = [];
  // Kept evidence on the supersede form: "sourceId|revisionId|start|end|role".
  for (const value of fd.getAll('keepEvidence')) {
    if (typeof value !== 'string') continue;
    const [sourceId, revisionId, start, end, role] = value.split('|');
    if (!sourceId || !start || !end) continue;
    evidence.push({
      sourceId,
      ...(revisionId ? { revisionId } : {}),
      startChar: Number(start),
      endChar: Number(end),
      role: role === 'supporting' ? 'supporting' : 'primary',
    });
  }
  // A span picked on the source page (or typed in).
  const sourceId = trimmed(fd, 'sourceId');
  if (sourceId && (trimmed(fd, 'startChar') || trimmed(fd, 'endChar'))) {
    const startChar = int(fd, 'startChar', 'Start offset');
    const endChar = int(fd, 'endChar', 'End offset');
    if (endChar <= startChar) throw new InputProblem('Select a span first: the end offset must be after the start offset.');
    const revisionId = trimmed(fd, 'revisionId');
    evidence.push({
      sourceId,
      ...(revisionId ? { revisionId } : {}),
      startChar,
      endChar,
      role: trimmed(fd, 'evidenceRole') === 'supporting' ? 'supporting' : 'primary',
    });
  }
  if (!evidence.length) throw new InputProblem('A record needs at least one cited source span.');
  return evidence;
}

async function recordFieldsFrom(fd: FormData): Promise<Omit<CreateRecordRequest, 'evidence' | 'supersedesRecordId'>> {
  const title = trimmed(fd, 'title');
  if (!title) throw new InputProblem('Give the record a title.');
  const statementMode = oneOf(trimmed(fd, 'statementMode'), statementModes, 'statement mode');
  if (statementMode === 'ai_extracted') throw new InputProblem('"AI extracted" is reserved for AI output; choose quoted, pasted or paraphrased.');
  const statedBy = await statedByFrom(fd);
  return {
    kind: oneOf(trimmed(fd, 'kind'), recordKinds, 'kind'),
    title,
    body: text(fd, 'body'),
    lifecycleStatus: oneOf(trimmed(fd, 'lifecycleStatus') || 'unknown', lifecycleStatuses, 'lifecycle status'),
    statedRole: oneOf(trimmed(fd, 'statedRole') || 'unknown', statedRoles, 'stated role'),
    statementMode,
    ...(statedBy !== undefined ? { statedByActorId: statedBy } : {}),
    ...timesFrom(fd),
  };
}

export async function createRecordAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  let record: RecordDetail;
  try {
    const evidence = evidenceFrom(fd);
    const fields = await recordFieldsFrom(fd);
    const supersedes = trimmed(fd, 'supersedesRecordId');
    record = await apiJson<RecordDetail>('/v1/records', {
      method: 'POST',
      body: { ...fields, evidence, ...(supersedes ? { supersedesRecordId: supersedes } : {}) },
    });
  } catch (error) {
    return failure(error);
  }
  redirect(readingReturn(fd, 'marked', record.evidence[0]?.id ?? null) ?? `/records/${record.id}?notice=created`);
}

/**
 * ADR-0015 §3, marking from text: save a suggestion quoting exactly the selected passage of the reading view.
 * `whoSaid` is one choice: `owner`, `assistant:<actor id>` (the assistant that wrote the message), `third_party`
 * or `unknown`, so the role and the actor can never disagree.
 */
export async function markPassageAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  let record: RecordDetail;
  try {
    const sourceId = trimmed(fd, 'sourceId');
    const revisionId = trimmed(fd, 'revisionId');
    if (!sourceId || !UUID.test(sourceId) || !revisionId || !UUID.test(revisionId)) throw new InputProblem('The passage no longer points at a source; select it again.');
    const startChar = int(fd, 'startChar', 'Start offset');
    const endChar = int(fd, 'endChar', 'End offset');
    if (endChar <= startChar) throw new InputProblem('Select a passage first.');
    const title = trimmed(fd, 'title');
    if (!title) throw new InputProblem('Give it a short title.');
    const whoSaid = trimmed(fd, 'whoSaid') || 'unknown';
    const [role, actorId] = whoSaid.split(':');
    const statedRole = oneOf(role ?? '', statedRoles, 'speaker');
    if (statedRole === 'assistant' && !(actorId && UUID.test(actorId))) throw new InputProblem('Choose who said it.');
    const statementMode = oneOf(trimmed(fd, 'statementMode') || 'quoted', statementModes, 'statement mode');
    if (statementMode === 'ai_extracted') throw new InputProblem('"AI extracted" is reserved for AI output.');
    record = await apiJson<RecordDetail>('/v1/records', {
      method: 'POST',
      body: {
        kind: oneOf(trimmed(fd, 'kind'), recordKinds, 'kind'),
        title,
        statementMode,
        statedRole,
        ...(statedRole === 'assistant' ? { statedByActorId: actorId } : {}),
        evidence: [{ sourceId, revisionId, startChar, endChar, role: 'primary' }],
      },
    });
  } catch (error) {
    return failure(error);
  }
  redirect(readingReturn(fd, 'marked', record.evidence[0]?.id ?? null) ?? `/records/${record.id}?notice=created`);
}

export async function supersedeRecordAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const oldId = trimmed(fd, 'recordId');
  let record: RecordDetail;
  try {
    const evidence = evidenceFrom(fd);
    const fields = await recordFieldsFrom(fd);
    record = await apiJson<RecordDetail>(`/v1/records/${oldId}/supersede`, { method: 'POST', body: { ...fields, evidence } });
  } catch (error) {
    return failure(error);
  }
  redirect(`/records/${record.id}?notice=superseding`);
}

export async function updateRecordAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const id = trimmed(fd, 'recordId');
  try {
    const body: UpdateRecordRequest = { ...timesFrom(fd) };
    if (fd.has('lifecycleStatus')) body.lifecycleStatus = oneOf(trimmed(fd, 'lifecycleStatus'), lifecycleStatuses, 'lifecycle status');
    if (fd.has('title')) {
      const title = trimmed(fd, 'title');
      if (!title) throw new InputProblem('Give the record a title.');
      body.title = title;
    }
    if (fd.has('body')) body.body = text(fd, 'body');
    if (fd.has('kind')) body.kind = oneOf(trimmed(fd, 'kind'), recordKinds, 'kind');
    if (fd.has('statedRole')) body.statedRole = oneOf(trimmed(fd, 'statedRole'), statedRoles, 'stated role');
    if (fd.has('statementMode')) {
      const mode = oneOf(trimmed(fd, 'statementMode'), statementModes, 'statement mode');
      if (mode === 'ai_extracted') throw new InputProblem('"AI extracted" is reserved for AI output.');
      body.statementMode = mode;
    }
    const statedBy = await statedByFrom(fd);
    if (statedBy !== undefined) body.statedByActorId = statedBy;
    const note = trimmed(fd, 'note');
    if (note) body.note = note;
    await apiJson(`/v1/records/${id}`, { method: 'PATCH', body });
  } catch (error) {
    return failure(error);
  }
  redirect(`/records/${id}?notice=edited`);
}

/** Adds one more cited span to a record that already exists (the "cite a passage" form on a source page). */
export async function addEvidenceAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const id = trimmed(fd, 'recordId');
  try {
    const sourceId = trimmed(fd, 'sourceId');
    if (!UUID.test(id) || !UUID.test(sourceId)) throw new InputProblem('Open the source from the record ("Cite another passage") and try again.');
    const startChar = int(fd, 'startChar', 'Start offset');
    const endChar = int(fd, 'endChar', 'End offset');
    if (endChar <= startChar) throw new InputProblem('Select a passage first: the end offset must be after the start offset.');
    const revisionId = trimmed(fd, 'revisionId');
    const evidence: EvidenceInput = {
      sourceId,
      ...(revisionId ? { revisionId } : {}),
      startChar,
      endChar,
      role: trimmed(fd, 'evidenceRole') === 'supporting' ? 'supporting' : 'primary',
    };
    await apiJson(`/v1/records/${encodeURIComponent(id)}/evidence`, { method: 'POST', body: evidence });
  } catch (error) {
    return failure(error);
  }
  redirect(`/records/${id}?notice=evidence-added`);
}

export async function removeEvidenceAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const id = trimmed(fd, 'recordId');
  const evidenceId = trimmed(fd, 'evidenceId');
  if (!UUID.test(id) || !UUID.test(evidenceId)) return invalid('Reload the page and try again.');
  try {
    await apiJson(`/v1/records/${encodeURIComponent(id)}/evidence/${encodeURIComponent(evidenceId)}`, { method: 'DELETE' });
  } catch (error) {
    return failure(error);
  }
  redirect(`/records/${id}?notice=evidence-removed`);
}

export async function confirmRecordAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const id = trimmed(fd, 'recordId');
  // ADR-0015 §3, "replace an earlier decision": the approval names the record this one replaces.
  const antecedent = trimmed(fd, 'antecedentRecordId');
  try {
    const note = trimmed(fd, 'note');
    if (fd.has('antecedentRecordId') && !antecedent) throw new InputProblem('Choose the earlier decision this one replaces.');
    if (antecedent && !note) throw new InputProblem('Say in a few words why it replaces the earlier decision.');
    await apiJson(`/v1/records/${id}/confirm`, {
      method: 'POST',
      body: { ...(note ? { note } : {}), ...(antecedent ? { antecedentRecordId: antecedent } : {}) },
    });
  } catch (error) {
    return failure(error);
  }
  const notice = antecedent ? 'confirmed-replacing' : 'confirmed';
  redirect(readingReturn(fd, notice) ?? `/records/${id}?notice=${notice}`);
}

export async function rejectRecordAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const id = trimmed(fd, 'recordId');
  const reason = trimmed(fd, 'reason');
  if (!reason) return invalid('Say why the candidate is rejected.');
  try {
    await apiJson(`/v1/records/${id}/reject`, { method: 'POST', body: { reason } });
  } catch (error) {
    return failure(error);
  }
  redirect(readingReturn(fd, 'rejected') ?? `/records/${id}?notice=rejected`);
}

export async function setStatusAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const id = trimmed(fd, 'recordId');
  try {
    const lifecycleStatus = oneOf(trimmed(fd, 'lifecycleStatus'), lifecycleStatuses, 'lifecycle status');
    const observedAtStatus = oneOf(trimmed(fd, 'observedAtStatus') || 'unknown', timeStatuses, 'observed time status');
    if (observedAtStatus === 'conflicting') throw new InputProblem('Use "Edit" to record conflicting observed times.');
    let observedAt: string | null = null;
    if (observedAtStatus === 'known') {
      observedAt = isoFromInput(trimmed(fd, 'observedAt'));
      if (!observedAt) throw new InputProblem('Observed time is marked known: enter a date (UTC), or choose unknown.');
    }
    const note = trimmed(fd, 'note');
    await apiJson(`/v1/records/${id}/status`, {
      method: 'POST',
      body: { lifecycleStatus, observedAt, observedAtStatus, ...(note ? { note } : {}) },
    });
  } catch (error) {
    return failure(error);
  }
  redirect(readingReturn(fd, 'status') ?? `/records/${id}?notice=status`);
}

export async function deleteRecordAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const id = trimmed(fd, 'recordId');
  if (fd.get('confirmDelete') !== 'on') return invalid('Tick the box to confirm the deletion.');
  try {
    await apiJson(`/v1/records/${id}`, { method: 'DELETE' });
  } catch (error) {
    return failure(error);
  }
  redirect('/records?notice=deleted');
}

// ----- exports and backup -----------------------------------------------------------------------

export async function createContextPackAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  let pack: ContextPackResponse;
  try {
    const destination = oneOf(trimmed(fd, 'destination') || 'person', ['person', 'ai'] as const, 'destination');
    const kinds = allOf(fd, 'kinds', recordKinds);
    const states = allOf(fd, 'reviewStates', reviewStates);
    const statuses = allOf(fd, 'lifecycleStatuses', lifecycleStatuses);
    const title = trimmed(fd, 'title');
    pack = await apiJson<ContextPackResponse>('/v1/exports/context-pack', {
      method: 'POST',
      timeoutMs: API_LONG_TIMEOUT_MS,
      body: {
        destination,
        ...(kinds.length ? { kinds } : {}),
        reviewStates: states.length ? states : ['confirmed'],
        ...(statuses.length ? { lifecycleStatuses: statuses } : {}),
        includeExcerpts: fd.get('includeExcerpts') === 'on',
        ...(title ? { title } : {}),
      },
    });
  } catch (error) {
    return failure(error);
  }
  redirect(`/export?run=${pack.exportRunId}`);
}

type RestoreResult = { restored: Record<string, number>; workspaceId: string };

export async function restoreAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const upload = await readUpload(fd, 'backup');
    if (!upload) throw new InputProblem('Choose a backup JSON file.');
    let backup: unknown;
    try {
      backup = JSON.parse(upload.content);
    } catch {
      throw new InputProblem('That file is not valid JSON. Choose a file downloaded from "Download backup".');
    }
    if (!backup || typeof backup !== 'object' || Array.isArray(backup)) throw new InputProblem('That file is not a POII backup.');
    const result = await apiJson<RestoreResult>('/v1/restore', { method: 'POST', body: { backup }, timeoutMs: API_LONG_TIMEOUT_MS });
    const parts = Object.entries(result.restored).map(([key, n]) => `${n} ${key}`);
    return { ok: true, message: `Restore finished into workspace ${result.workspaceId}: ${parts.join(', ')}.` };
  } catch (error) {
    return failure(error);
  }
}
