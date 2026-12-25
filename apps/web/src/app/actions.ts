'use server';

// Server actions: every write goes to the API over HTTP. Successful actions redirect; failures come back
// as readable problems (API error code and message) for the form to show.
import { redirect } from 'next/navigation';
import type {
  ActorView,
  ContextPackResponse,
  CreateRecordRequest,
  CurrentDecision,
  EvidenceInput,
  RecordDetail,
  SourceView,
  UpdateRecordRequest,
} from '@poii/contracts';
import { lifecycleStatuses, recordKinds, reviewStates, statedRoles, statementModes, timeStatuses } from '@poii/contracts';
import type { ActionState } from '@/lib/action-state';
import { apiJson, apiJsonReply, apiTry, toProblem, type Problem } from '@/lib/api';
import { API_LONG_TIMEOUT_MS } from '@/lib/timeouts';
import { idOrUndefined } from '@/lib/files';
import { isoFromInput, parseConflictLines, type TimeConflictValue } from '@/lib/format';
import { addFileRevision, bringInUpload, readingHref, uploadBytes } from '@/lib/file-bring-in';
import { KEPT_KINDS, guessMediaType, readTextUpload, uploadRefusal, uploadRefusalCode } from '@/lib/upload';
import { recordsListReturn } from '@/lib/notices';
import { readingReturn } from '@/lib/reading';
import { confirmRefused } from '@/lib/confirm-refused';
import { retryKey } from '@/lib/retry-key';
import { confirmSaved } from '@/lib/save-and-confirm';
import { SESSION_COOKIE } from '@/lib/session';
import { BACKUP_SAMPLE, BACKUP_SAMPLE_VALUE, PLANT_SALE_SAMPLE, sampleSpan } from '@/lib/sample';

class InputProblem extends Error {
  constructor(message: string, readonly code = 'invalid_input') {
    super(message);
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const fail = (problem: Problem): ActionState => ({ ok: false, problem });
const invalid = (message: string): ActionState => fail({ code: 'invalid_input', message });
const failure = (error: unknown): ActionState =>
  error instanceof InputProblem ? fail({ code: error.code, message: error.message }) : fail(toProblem(error));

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

/** One end of the quoted passage, as the selection (or a typed position) put it in the form. */
function passageEnd(fd: FormData, name: 'startChar' | 'endChar'): number {
  const raw = trimmed(fd, name);
  if (!raw) throw new InputProblem('Select the passage in the text, then press “Use current selection”.');
  if (!/^\d+$/.test(raw)) throw new InputProblem('The position of a passage is a whole number.');
  return Number(raw);
}
/** A file chosen in a form: its text, or, for a kind POII keeps as a file (ADR-0025 §1), its bytes. */
type ChosenFile =
  | { content: string; bytes?: undefined; fileName: string; mediaType: string }
  | { content?: undefined; bytes: Uint8Array<ArrayBuffer>; fileName: string; mediaType: string };

/**
 * The file chosen in a form, as text. A file that is not text saved as UTF-8 (text in another encoding, sound, video,
 * an archive) or that is empty is refused here, before anything is saved: the `accept` list on the file field is only
 * a hint to the browser, and whatever is saved as a source stays as it is (lib/upload.ts). With `files`, a PDF, an
 * office file, a picture, RTF or an e-book comes back as its bytes, to be brought in as a file (ADR-0025).
 */
async function readUpload(fd: FormData, name: string, options: { files?: boolean } = {}): Promise<ChosenFile | null> {
  const file = fd.get(name);
  if (!file || typeof file === 'string') return null;
  // No file chosen: the browser sends the field as an empty file without a name. Sent by script, such a part reaches
  // the action with the word "undefined" as its name (the form reader gives a part without a file name none at all).
  if (file.size === 0 && (!file.name || file.name === 'undefined')) return null;
  const bytes = new Uint8Array(await file.arrayBuffer());
  const reading = readTextUpload(bytes);
  if (!reading.ok) {
    if (options.files && reading.reason === 'kind' && KEPT_KINDS.has(reading.kind)) {
      return { bytes, fileName: file.name, mediaType: file.type || 'application/octet-stream' };
    }
    throw new InputProblem(uploadRefusal(file.name, reading), uploadRefusalCode(reading));
  }
  return { content: reading.text, fileName: file.name, mediaType: guessMediaType(file.name, file.type) };
}

/** The file's name as a message shows it: no control characters, and not longer than a line. */
const nameInMessage = (fileName: string) => {
  const clean = fileName.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return clean ? `"${clean.length > 80 ? `${clean.slice(0, 79)}…` : clean}"` : 'The file';
};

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
  let next: string;
  try {
    const upload = await readUpload(fd, 'file', { files: true });
    if (upload?.bytes) {
      // ADR-0025: a PDF, an office file, a picture: kept unchanged and read by a job, which the next page waits on. The
      // form sent it whole (up to its 64 MB limit); with JavaScript the browser sends it in parts instead.
      // Added from a project's page: the job files it there once it has brought it in.
      const uploadId = await uploadBytes(upload.bytes, upload.fileName, upload.mediaType);
      const jobId = await bringInUpload(uploadId, {
        title: trimmed(fd, 'title') || undefined, aiAllowed: fd.get('neverSendToAi') !== 'on', projectId: idOrUndefined(trimmed(fd, 'projectId')),
      });
      next = readingHref(jobId);
    } else {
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
      const source = await apiJson<SourceView>('/v1/sources', {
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
      // Added from a project's page: filed in that project, as its home unless the content was already in POII (an
      // existing source keeps the home it has). The source is saved either way; a filing that fails says so. A file
      // brought in by a job above is filed by the job, the same way, once it has read it.
      const projectId = idOrUndefined(trimmed(fd, 'projectId'));
      let filed: 'no' | 'yes' | 'tightened' | 'failed' = 'no';
      if (projectId) {
        try {
          const result = await apiJson<{ filed: number; tightened: number }>('/v1/filing', {
            method: 'POST',
            body: { sourceIds: [source.id], projectId, home: !source.deduplicated },
          });
          filed = result.tightened ? 'tightened' : 'yes';
        } catch {
          filed = 'failed';
        }
      }
      // Straight into the reading view (ADR-0015 §3, reading first), as the sample does: the next step is to select a
      // passage there. The source's details stay one link away ("Details of this source").
      const notice =
        filed === 'failed' ? 'created-not-filed'
        : source.neverSendTightened ? 'deduplicated-never-send'
        : filed === 'tightened' ? 'filed-never-send'
        : source.deduplicated ? 'deduplicated'
        : 'created-read';
      next = `/sources/${source.id}/read?notice=${notice}`;
    }
  } catch (error) {
    return failure(error);
  }
  redirect(next);
}

/**
 * ADR-0025 and ADR-0017, with JavaScript: the browser has sent a chosen file in parts (lib/uploader.ts) and it is
 * whole; this starts the job that brings it in, as a new source or as a new version of a source that is a file, and
 * says where to wait for it. The form's own action does all of it without JavaScript (createSourceAction,
 * addRevisionAction).
 */
export async function startFileBringInAction(input: {
  uploadId: string;
  title?: string;
  neverSendToAi?: boolean;
  sourceId?: string;
  note?: string;
  /** Added from a project's page: the job files the new source there. */
  projectId?: string;
}): Promise<{ ok: true; href: string } | { ok: false; problem: Problem }> {
  try {
    if (!UUID.test(input.uploadId) || (input.sourceId !== undefined && !UUID.test(input.sourceId))) throw new InputProblem('Reload the page and try again.');
    if (input.projectId !== undefined && !UUID.test(input.projectId)) throw new InputProblem('Reload the page and try again.');
    const title = (input.title ?? '').trim().slice(0, 500);
    const note = (input.note ?? '').trim().slice(0, 2000);
    if (input.sourceId) {
      const jobId = await addFileRevision(input.sourceId, input.uploadId, note || undefined);
      return { ok: true, href: readingHref(jobId, input.sourceId) };
    }
    const jobId = await bringInUpload(input.uploadId, { title: title || undefined, aiAllowed: !input.neverSendToAi, projectId: input.projectId });
    return { ok: true, href: readingHref(jobId) };
  } catch (error) {
    const state = failure(error);
    return { ok: false, problem: state && !state.ok ? state.problem : { code: 'unknown_error', message: 'Something went wrong.' } };
  }
}

/**
 * Home (ADR-0015 §3, ADR-0023 §4): bring in a made-up sample conversation (lib/sample.ts), the plant sale or, from its
 * own button, the backup time, with one suggestion already marked, and open it for reading. Bringing it in again
 * changes nothing.
 */
export async function createSampleAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const backup = fd.get('sample') === BACKUP_SAMPLE_VALUE;
  const sample = backup ? BACKUP_SAMPLE : PLANT_SALE_SAMPLE;
  let sourceId: string;
  let again: boolean;
  try {
    const source = await apiJson<SourceView>('/v1/sources', {
      method: 'POST',
      body: { title: sample.title, kind: 'paste', content: sample.content, mediaType: 'text/markdown', origin: { sample: true } },
    });
    sourceId = source.id;
    again = source.deduplicated ?? false;
    if (!again) {
      await apiJson<RecordDetail>('/v1/records', {
        method: 'POST',
        body: {
          kind: 'decision',
          title: sample.decisionTitle,
          statementMode: 'quoted',
          statedRole: 'unknown',
          evidence: [{ sourceId: source.id, ...sampleSpan(sample) }],
        },
      });
    }
  } catch (error) {
    return failure(error);
  }
  // Each sample's notice says its own next step; a sample brought in before says that it was here already.
  redirect(`/sources/${sourceId}/read?notice=${backup ? 'sample' : again ? 'deduplicated' : 'sample-replaced'}`);
}

export async function addRevisionAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const id = trimmed(fd, 'sourceId');
  // ADR-0025 §5: a source that is a file takes a new version of the file (other bytes), read by the same job; a
  // source of text takes text. The page says which it is; the API checks it again.
  const fileSource = fd.get('fileSource') === '1';
  let next: string;
  try {
    const upload = await readUpload(fd, 'file', { files: fileSource });
    const note = trimmed(fd, 'note');
    if (fileSource) {
      if (!upload) throw new InputProblem('Choose the new version of the file.');
      if (!upload.bytes) {
        throw new InputProblem(
          `${nameInMessage(upload.fileName)} is text, and this source is a file, so a new version of it must be a file too (a PDF, a Word, Excel or PowerPoint file, or a picture). Nothing was saved. Add the text as a source of its own under "Add a source".`,
          'file_is_text',
        );
      }
      if (!UUID.test(id)) throw new InputProblem('Reload the page and try again.');
      const uploadId = await uploadBytes(upload.bytes, upload.fileName, upload.mediaType);
      next = readingHref(await addFileRevision(id, uploadId, note || undefined), id);
    } else {
      const content = upload?.content ?? text(fd, 'content').replace(/\r\n?/g, '\n');
      if (!content.trim()) throw new InputProblem('Paste the new content or choose a file.');
      await apiJson(`/v1/sources/${id}/revisions`, { method: 'POST', body: { content, ...(note ? { note } : {}) } });
      // Back to the Reader's "Details" (readPanel), at the new version.
      next = readingReturn(fd, 'revision') ?? `/sources/${id}/read?panel=details&notice=revision`;
    }
  } catch (error) {
    return failure(error);
  }
  redirect(next);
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
  redirect(readingReturn(fd, 'updated') ?? `/sources/${id}/read?panel=details&notice=updated`);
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
  redirect('/files?notice=deleted');
}

// ----- records ----------------------------------------------------------------------------------
// An action taken in the reading view goes back there with readingReturn (lib/reading.ts).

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
    const startChar = passageEnd(fd, 'startChar');
    const endChar = passageEnd(fd, 'endChar');
    if (endChar <= startChar) throw new InputProblem('Select a passage first: its end must come after its start.');
    const revisionId = trimmed(fd, 'revisionId');
    evidence.push({
      sourceId,
      ...(revisionId ? { revisionId } : {}),
      startChar,
      endChar,
      role: trimmed(fd, 'evidenceRole') === 'supporting' ? 'supporting' : 'primary',
    });
  }
  if (!evidence.length) throw new InputProblem('Select the passage the record rests on, then press “Use current selection”.');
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

/**
 * A new record's Idempotency-Key: a send whose answer was lost, sent again, gets the record the first one made instead
 * of a second one (lib/retry-key.ts; docs/quality/experience-audit.md, EA-005).
 */
/**
 * Makes a record, sent with a retry key (quality audit EA-005), so a send whose answer was lost and is sent again
 * gets the record the first made. But if that record was rejected or deleted since, the same passage marked again
 * the same way is the person's new choice: a replayed answer naming a record that is gone or rejected is sent once
 * more with a key that names it, and so makes a new record (and so on, a few times at most).
 */
async function postRecord(body: object): Promise<RecordDetail> {
  const { cookies } = await import('next/headers');
  const session = (await cookies()).get(SESSION_COOKIE)?.value;
  let key = retryKey('record', session, body);
  for (let attempt = 0; ; attempt++) {
    const { body: record, replayed } = await apiJsonReply<RecordDetail>('/v1/records', { method: 'POST', body, idempotencyKey: key });
    if (!replayed || attempt === 4) return record;
    const now = await apiTry<RecordDetail>(`/v1/records/${record.id}`);
    const gone = now.ok ? now.data.reviewState === 'rejected' : now.problem.status === 404;
    // As it is now: it may have been confirmed since the first answer was made.
    if (!gone) return now.ok ? now.data : record;
    key = retryKey('record', session, { after: record.id, body });
  }
}

/**
 * Where a record just saved leads, with its notice. With "Save and confirm" (`then=confirm`) it is confirmed first, as
 * the Confirm button does: POST /v1/records/:id/confirm with no antecedent of its own, so the approval names the record
 * it was written to replace, if any. If that fails, the record waits for review and the notice says so.
 */
async function savedReturn(fd: FormData, saved: RecordDetail): Promise<string> {
  const to = (inReader: string, onRecord = inReader) =>
    readingReturn(fd, inReader, saved.evidence[0]?.id ?? null) ?? `/records/${saved.id}?notice=${onRecord}`;
  // The same send repeated can find its record confirmed: then "Nobody has confirmed it yet" would be untrue.
  if (trimmed(fd, 'then') !== 'confirm') return saved.reviewState === 'confirmed' ? to('created') : to('marked', 'created');
  const { record, failed } = await confirmSaved(saved, {
    confirm: id => apiJson<RecordDetail>(`/v1/records/${id}/confirm`, { method: 'POST', body: {} }),
    read: id => apiJson<RecordDetail>(`/v1/records/${id}`),
  });
  return to(failed ?? ((await othersInForce(record)) ? 'confirmed-others' : 'confirmed'));
}

export async function createRecordAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  let record: RecordDetail;
  try {
    const evidence = evidenceFrom(fd);
    const fields = await recordFieldsFrom(fd);
    const supersedes = trimmed(fd, 'supersedesRecordId');
    const body = { ...fields, evidence, ...(supersedes ? { supersedesRecordId: supersedes } : {}) };
    record = await postRecord(body);
  } catch (error) {
    return failure(error);
  }
  redirect(await savedReturn(fd, record));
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
    const startChar = passageEnd(fd, 'startChar');
    const endChar = passageEnd(fd, 'endChar');
    if (endChar <= startChar) throw new InputProblem('Select a passage first.');
    const title = trimmed(fd, 'title');
    if (!title) throw new InputProblem('Give it a short title.');
    const whoSaid = trimmed(fd, 'whoSaid') || 'unknown';
    const [role, actorId] = whoSaid.split(':');
    const statedRole = oneOf(role ?? '', statedRoles, 'speaker');
    if (statedRole === 'assistant' && !(actorId && UUID.test(actorId))) throw new InputProblem('Choose who said it.');
    const statementMode = oneOf(trimmed(fd, 'statementMode') || 'quoted', statementModes, 'statement mode');
    if (statementMode === 'ai_extracted') throw new InputProblem('"AI extracted" is reserved for AI output.');
    const body = {
      kind: oneOf(trimmed(fd, 'kind'), recordKinds, 'kind'),
      title,
      statementMode,
      statedRole,
      ...(statedRole === 'assistant' ? { statedByActorId: actorId } : {}),
      evidence: [{ sourceId, revisionId, startChar, endChar, role: 'primary' }],
    };
    record = await postRecord(body);
  } catch (error) {
    return failure(error);
  }
  redirect(await savedReturn(fd, record));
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

/**
 * Adds one more cited span to a record that already exists: the "cite a passage" form on a source page, or "Add as
 * evidence to an existing record" in the reading view (sketch 3), which goes back to the reading view with the new
 * mark open.
 */
export async function addEvidenceAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const id = trimmed(fd, 'recordId');
  let target: string;
  try {
    const sourceId = trimmed(fd, 'sourceId');
    if (!UUID.test(id) || !UUID.test(sourceId)) {
      throw new InputProblem(
        trimmed(fd, 'readSource')
          ? 'Choose the record this passage is evidence for.'
          : 'Open the source from the record ("Cite another passage") and try again.',
      );
    }
    const startChar = passageEnd(fd, 'startChar');
    const endChar = passageEnd(fd, 'endChar');
    if (endChar <= startChar) throw new InputProblem('Select a passage first: its end must come after its start.');
    const revisionId = trimmed(fd, 'revisionId');
    const evidence: EvidenceInput = {
      sourceId,
      ...(revisionId ? { revisionId } : {}),
      startChar,
      endChar,
      role: trimmed(fd, 'evidenceRole') === 'supporting' ? 'supporting' : 'primary',
    };
    const record = await apiJson<RecordDetail>(`/v1/records/${encodeURIComponent(id)}/evidence`, { method: 'POST', body: evidence });
    const added = record.evidence.find(
      e => e.sourceId === sourceId && e.locator.startChar === startChar && e.locator.endChar === endChar && (!revisionId || e.locator.revisionId === revisionId),
    );
    target = readingReturn(fd, 'evidence-added', added?.id ?? null) ?? `/records/${id}?notice=evidence-added`;
  } catch (error) {
    return failure(error);
  }
  redirect(target);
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

/**
 * Whether a decision just confirmed without naming an earlier one leaves other decisions counting as decided too, so
 * the notice can ask whether it replaces one of them. A record written as a replacement already names the one it
 * replaces. When the current decisions cannot be read, it does not ask.
 */
async function othersInForce(record: RecordDetail): Promise<boolean> {
  if (record.kind !== 'decision' || record.supersedesRecordId || record.approvals.some(a => a.antecedentRecordId)) return false;
  const current = await apiTry<CurrentDecision[]>('/v1/decisions/current?limit=2'); // two are enough: one of them is another
  return current.ok && current.data.some(d => d.record.id !== record.id);
}

export async function confirmRecordAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const id = trimmed(fd, 'recordId');
  // ADR-0015 §3, "replace an earlier decision": the approval names the record this one replaces. The reason is
  // optional, as the API has it; it is kept with the approval when given.
  const antecedent = trimmed(fd, 'antecedentRecordId');
  let record: RecordDetail;
  try {
    const note = trimmed(fd, 'note');
    if ((fd.has('replacing') || fd.has('antecedentRecordId')) && !antecedent) throw new InputProblem('Choose the earlier decision this one replaces.');
    if (antecedent && !UUID.test(antecedent)) throw new InputProblem('Reload the page and try again.');
    record = await apiJson<RecordDetail>(`/v1/records/${id}/confirm`, {
      method: 'POST',
      body: { ...(note ? { note } : {}), ...(antecedent ? { antecedentRecordId: antecedent } : {}) },
    });
  } catch (error) {
    return error instanceof InputProblem ? failure(error) : fail(confirmRefused(error, id));
  }
  const notice = antecedent ? 'confirmed-replacing' : (await othersInForce(record)) ? 'confirmed-others' : 'confirmed';
  // From the records list, "Choose which" needs to know which record was confirmed (`record=`).
  const listed = recordsListReturn(trimmed(fd, 'listReturn'), notice, notice === 'confirmed-others' ? id : undefined);
  redirect(readingReturn(fd, notice) ?? listed ?? `/records/${id}?notice=${notice}`);
}

/**
 * "Does this replace an earlier decision? Choose which", for a decision already confirmed on its own while others
 * count as decided (first-use findings, ADR-0015 step 9). A confirmed record takes no antecedent afterwards (the API
 * answers 409 already_confirmed), so this uses the replace API as it is: a replacement of the earlier decision, written
 * with this decision's words, attribution and passages, then confirmed by the same person, whose approval names this
 * decision. Afterwards only the replacement counts: the earlier decision is superseded by it and this one is named by
 * its approval. Both stay, with their history. Confirming stays the person's act, with their authority recorded.
 */
export async function replaceEarlierAction(_state: ActionState, fd: FormData): Promise<ActionState> {
  const id = trimmed(fd, 'recordId');
  const earlier = trimmed(fd, 'antecedentRecordId');
  let replacement: RecordDetail | undefined;
  try {
    if (!earlier) throw new InputProblem('Choose the earlier decision this one replaces.');
    if (!UUID.test(id) || !UUID.test(earlier) || id === earlier) throw new InputProblem('Reload the page and try again.');
    const record = await apiJson<RecordDetail>(`/v1/records/${id}`);
    if (record.kind !== 'decision' || record.reviewState !== 'confirmed') {
      throw new InputProblem('Only a confirmed decision can be said to replace an earlier one this way.');
    }
    if (record.statementMode === 'ai_extracted') {
      throw new InputProblem('This decision was found by AI, so POII cannot write it again in your name. Open the earlier decision and choose "Replace" there.');
    }
    const evidence: EvidenceInput[] = record.evidence
      .filter(e => e.available && e.sourceId)
      .map(e => ({
        sourceId: e.sourceId as string,
        revisionId: e.revisionId ?? e.locator.revisionId,
        startChar: e.locator.startChar,
        endChar: e.locator.endChar,
        role: e.role,
      }));
    if (!evidence.length) throw new InputProblem('The passage this decision quotes can no longer be shown, so it cannot be written again.');
    const body: CreateRecordRequest = {
      kind: record.kind,
      title: record.title,
      body: record.body,
      lifecycleStatus: record.lifecycleStatus,
      statedByActorId: record.statedByActorId,
      statedRole: record.statedRole,
      statementMode: record.statementMode,
      effectiveAt: record.effectiveAt,
      effectiveAtStatus: record.effectiveAtStatus,
      observedAt: record.observedAt,
      observedAtStatus: record.observedAtStatus,
      timeConflicts: record.timeConflicts,
      evidence,
    };
    replacement = await apiJson<RecordDetail>(`/v1/records/${earlier}/supersede`, { method: 'POST', body });
    const note = trimmed(fd, 'note');
    await apiJson(`/v1/records/${replacement.id}/confirm`, {
      method: 'POST',
      body: { antecedentRecordId: id, ...(note ? { note } : {}) },
    });
  } catch (error) {
    // This decision was itself replaced meanwhile: its page no longer offers this form (and without JavaScript would lose
    // the answer with it), so the person lands on the suggestion just written, told what happened.
    if (replacement && toProblem(error).code === 'already_replaced') redirect(`/records/${replacement.id}?notice=saved-replaced-meanwhile`);
    // Refused after the replacement was written: the way to it, because a second press would write another.
    return replacement ? fail(confirmRefused(error, id, replacement.id)) : failure(error);
  }
  const readSource = trimmed(fd, 'readSource');
  const mark = replacement.evidence.find(e => e.sourceId === readSource)?.id ?? null;
  redirect(readingReturn(fd, 'confirmed-replacing', mark) ?? `/records/${replacement.id}?notice=confirmed-replacing`);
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
  redirect(readingReturn(fd, 'rejected') ?? recordsListReturn(trimmed(fd, 'listReturn'), 'rejected') ?? `/records/${id}?notice=rejected`);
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
