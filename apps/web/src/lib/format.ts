// Pure presentation helpers. Times are shown and entered in UTC so server rendering is unambiguous.

export type TimeStatusValue = 'known' | 'unknown' | 'not_applicable' | 'conflicting';
export type TimeConflictValue = { value: string | null; sourceId?: string; note?: string };

/** "2026-03-04 16:02 UTC", or an empty string for null. */
export function formatTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())} UTC`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "30 Nov 2026" (UTC), for short lists where the minute does not matter; an empty string for null. */
export function formatDay(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/**
 * When a past moment was, as "since …" puts it on Start (sketch 1, "since Wed 26 Nov"): the time when it was today,
 * the weekday and day when it was this year, and the full day otherwise. UTC, like every time on screen.
 */
export function sinceWords(iso: string, now = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return `since ${iso}`;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (date.toISOString().slice(0, 10) === now.toISOString().slice(0, 10)) {
    return `since ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())} UTC today`;
  }
  return `since ${weekdayDay(iso, now)}`;
}

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/**
 * A past day written out, as Home dates "Since your last visit" (the New look's "Monday 30 November"): the time when it
 * was today, the weekday and day this year, and with its year before that. UTC, like every time on screen.
 */
export function fullDayWords(iso: string, now = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (date.toISOString().slice(0, 10) === now.toISOString().slice(0, 10)) {
    return `Today, ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())} UTC`;
  }
  const day = `${DAY_NAMES[date.getUTCDay()]} ${date.getUTCDate()} ${MONTH_NAMES[date.getUTCMonth()]}`;
  return date.getUTCFullYear() === now.getUTCFullYear() ? day : `${day} ${date.getUTCFullYear()}`;
}

/**
 * When something happened, short, as Home's rows say it (the New look's "today 15:02"): the time today, "yesterday",
 * the weekday and day within the week, the day this year ("30 Nov"), and with its year before that. UTC, like every
 * time on screen.
 */
export function shortWhen(iso: string | null | undefined, now = new Date()): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  const day = (d: Date) => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const daysAgo = Math.round((day(now) - day(date)) / 86_400_000);
  if (daysAgo === 0) return `today ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())} UTC`;
  if (daysAgo === 1) return 'yesterday';
  if (daysAgo > 1 && daysAgo < 7) return `${WEEKDAYS[date.getUTCDay()]} ${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}`;
  return date.getUTCFullYear() === now.getUTCFullYear() ? `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}` : formatDay(iso);
}

/**
 * A day as the picture names it ("as it was on Wed 26 Nov"): the weekday and day when it is this year, the full day
 * otherwise. UTC.
 */
export function weekdayDay(iso: string, now = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  if (date.getUTCFullYear() === now.getUTCFullYear()) {
    return `${WEEKDAYS[date.getUTCDay()]} ${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}`;
  }
  return formatDay(iso);
}

// ----- names and words in running text --------------------------------------------------------------

const FAMILY = /^claude-(opus|sonnet|haiku|fable)-(\d+)(?:-(\d+))?(?:-\d{8})?$/i;
const GPT = /^gpt-(\d+(?:\.\d+)?[a-z]?)(?:-(mini|nano|pro|turbo))?$/i;

/** A model id as people say it: "claude-opus-5-5" → "Claude Opus 5.5", "gpt-5.1-mini" → "GPT-5.1 mini". Anything else as it is. */
export function modelName(id: string): string {
  const claude = FAMILY.exec(id);
  if (claude) return `Claude ${claude[1]![0]!.toUpperCase()}${claude[1]!.slice(1).toLowerCase()} ${claude[2]}${claude[3] ? `.${claude[3]}` : ''}`;
  const gpt = GPT.exec(id);
  if (gpt) return `GPT-${gpt[1]}${gpt[2] ? ` ${gpt[2].toLowerCase()}` : ''}`;
  return id;
}

/**
 * An actor's name for people. An AI assistant recorded as "<provider> <model id>" ("Anthropic claude-opus-5-5")
 * reads "Claude Opus 5.5 (Anthropic)"; every other name is shown exactly as it was saved.
 */
export function actorName(name: string): string {
  const m = /^(Anthropic|OpenAI)\s+(\S+)$/.exec(name.trim());
  if (!m) return name;
  const model = modelName(m[2]!);
  return model === m[2] ? name : `${model} (${m[1]})`;
}

/** A label used inside a sentence: its first letter lower case, the rest as it is, so "AI" stays "AI". */
export function midSentence(label: string): string {
  return label ? `${label[0]!.toLowerCase()}${label.slice(1)}` : label;
}

/** Changes listed newest first, keeping only the latest one of each record, in the same order. */
export function latestPerRecord<T extends { record: { id: string } }>(changes: readonly T[]): T[] {
  const seen = new Set<string>();
  return changes.filter(c => (seen.has(c.record.id) ? false : (seen.add(c.record.id), true)));
}

/**
 * Where a source came from, in a word or two, as Start's "Continue reading" puts it before the date (sketch 1): the
 * chat app an import came from, the platform someone named when pasting, "Sample", or else `fallback` (how it came
 * in). An imported title already starts with its app ("ChatGPT · …"); that start is dropped so it is not said twice.
 */
export function sourceOrigin(
  source: { title: string; origin?: Record<string, unknown> | null },
  fallback: string,
): { label: string; title: string } {
  const o = source.origin ?? {};
  const provider = o.provider === 'chatgpt' ? 'ChatGPT' : o.provider === 'claude' ? 'Claude' : null;
  const platform = typeof o.platform === 'string' && o.platform.trim() ? o.platform.trim().slice(0, 40) : null;
  const label = provider ?? platform ?? (o.sample === true ? 'Sample' : fallback);
  const prefix = `${label} · `;
  const title = source.title.startsWith(prefix) && source.title.length > prefix.length ? source.title.slice(prefix.length) : source.title;
  return { label, title };
}

/** "line 20", or "lines 13–15". */
export function lineRange(start: number, end: number): string {
  return start === end ? `line ${start}` : `lines ${start}–${end}`;
}

export type TimeDisplay = { text: string; tone: 'known' | 'unknown' | 'na' | 'conflicting'; conflicts: string[] };

/** Renders a record time with its status. Unknown and conflicting are always explicit. */
export function describeTime(
  value: string | null | undefined,
  status: TimeStatusValue | string | null | undefined,
  conflicts: TimeConflictValue[] | null | undefined = null,
): TimeDisplay {
  switch (status) {
    case 'known':
      return value
        ? { text: formatTime(value), tone: 'known', conflicts: [] }
        : { text: 'marked known, but no time recorded', tone: 'unknown', conflicts: [] };
    case 'not_applicable':
      return { text: 'not applicable', tone: 'na', conflicts: [] };
    case 'conflicting': {
      const list = (conflicts ?? []).map(c => {
        const when = c.value ? formatTime(c.value) : NO_DATE;
        return c.note ? `${when} (${c.note})` : when;
      });
      if (value && list.length === 0) list.push(formatTime(value));
      return { text: 'sources disagree', tone: 'conflicting', conflicts: list };
    }
    default:
      return { text: 'not known', tone: 'unknown', conflicts: [] };
  }
}

/** A `datetime-local` (or date) input value, read as UTC, to an ISO time with offset. Null when empty or invalid. */
export function isoFromInput(input: string | null | undefined): string | null {
  const text = (input ?? '').trim();
  if (!text) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(text);
  if (!match) return null;
  const [, y, mo, d, h = '00', mi = '00', s = '00'] = match;
  const date = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s)));
  if (Number.isNaN(date.getTime()) || date.getUTCDate() !== Number(d) || date.getUTCMonth() !== Number(mo) - 1) return null;
  return date.toISOString();
}

/** An ISO time to a `datetime-local` value in UTC ("2026-03-04T16:02"). */
export function inputFromIso(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toISOString().slice(0, 16);
}

/** How a competing value without a date is written and shown: "no date catalogue page". */
export const NO_DATE = 'no date';
const UNDATED_LINE = /^(?:no date|undated)\b\s*(?:[-–—:|]\s*)?(.*)$/i;
const DATED_LINE = /^(\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?)?)\s*(?:[-–—:|]\s*)?(.*)$/;
/** "[2]" at the end of a line: the second of the sources listed under the box. */
const SOURCE_REF = /\s*\[(\d{1,3})\]$/;

/** A source a competing value can be said to come from. The title is null when the record does not cite it. */
export type ConflictSource = { id: string; title: string | null };

/**
 * The sources a form offers for competing values, in the order their numbers are shown: the sources the record
 * cites, then any other source a stored value already names (so that it stays visible and can be removed).
 */
export function conflictSourceList(cited: ConflictSource[], conflicts: TimeConflictValue[] | null | undefined): ConflictSource[] {
  const list: ConflictSource[] = [];
  for (const source of cited) if (!list.some(s => s.id === source.id)) list.push(source);
  for (const c of conflicts ?? []) if (c.sourceId && !list.some(s => s.id === c.sourceId)) list.push({ id: c.sourceId, title: null });
  return list;
}

export type ConflictLines = {
  conflicts: TimeConflictValue[];
  /** Lines that are neither a date nor "no date". */
  invalid: string[];
  /** Lines whose `[n]` is not one of the offered sources. */
  unknownSource: string[];
};

/**
 * Parses "one value per line": `2026-03-04 16:02 note…`, `2026-03-04 note…`, or `no date note…` (also
 * `undated note…`) for a competing value whose source carries no date. When `sourceIds` are offered, a line may
 * end with `[n]` to name the n-th of them as the source of that value. Bad lines are reported.
 */
export function parseConflictLines(text: string | null | undefined, sourceIds: readonly string[] = []): ConflictLines {
  const conflicts: TimeConflictValue[] = [];
  const invalid: string[] = [];
  const unknownSource: string[] = [];
  for (const raw of (text ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    let rest = line;
    let sourceId: string | undefined;
    const ref = sourceIds.length ? SOURCE_REF.exec(line) : null;
    if (ref) {
      sourceId = sourceIds[Number(ref[1]) - 1];
      if (!sourceId) {
        unknownSource.push(line);
        continue;
      }
      rest = line.slice(0, ref.index).trim();
    }
    const undated = UNDATED_LINE.exec(rest);
    const dated = undated ? null : DATED_LINE.exec(rest);
    const value = undated ? null : dated ? isoFromInput(dated[1]) : undefined;
    if (value === undefined || (dated && !value)) {
      invalid.push(line);
      continue;
    }
    const note = ((undated ?? dated)?.[undated ? 1 : 2] ?? '').trim();
    conflicts.push({ value, ...(sourceId ? { sourceId } : {}), ...(note ? { note: note.slice(0, 500) } : {}) });
  }
  return { conflicts, invalid, unknownSource };
}

/** Inverse of parseConflictLines, for prefilling a textarea. */
export function conflictLines(conflicts: TimeConflictValue[] | null | undefined, sourceIds: readonly string[] = []): string {
  return (conflicts ?? [])
    .map(c => {
      const at = c.sourceId ? sourceIds.indexOf(c.sourceId) : -1;
      return [c.value ? inputFromIso(c.value).replace('T', ' ') : NO_DATE, c.note ?? '', at >= 0 ? `[${at + 1}]` : ''].filter(Boolean).join(' ');
    })
    .join('\n');
}

/**
 * The contract keeps one `timeConflicts` list per record. The web app tags each value's note with the field
 * it belongs to ("effective: …" / "observed: …"); untagged values are shown under every conflicting field.
 */
export function conflictsFor(field: 'effective' | 'observed', conflicts: TimeConflictValue[] | null | undefined): TimeConflictValue[] {
  const all = conflicts ?? [];
  const tag = (c: TimeConflictValue) => /^(effective|observed)\b:?\s*/.exec(c.note ?? '')?.[1];
  return all
    .filter(c => {
      const t = tag(c);
      return !t || t === field;
    })
    .map(c => {
      const note = (c.note ?? '').replace(/^(effective|observed)\b:?\s*/, '');
      const { note: _drop, ...rest } = c;
      return note ? { ...rest, note } : rest;
    });
}

/** "third_party" → "third party". */
export function humanize(value: string | null | undefined): string {
  return (value ?? '').replace(/_/g, ' ');
}

export type HeadlinePart = { text: string; hit: boolean };

const HEADLINE_ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"' };

/**
 * Splits a search snippet into plain-text parts. The API escapes the source text (& < > ") and marks each hit
 * with POII's own <b>…</b> (safeHeadline in apps/api/src/domain/search-span.ts). Only those markers become
 * highlights: they are found before anything is unescaped, so a `<b>` written in a source (sent as `&lt;b&gt;`)
 * stays text. The escaping is then undone in one pass, so the snippet reads exactly like the source
 * (`a < b`, not `a &lt; b`). The parts are rendered as React text, never as HTML.
 */
export function headlineParts(headline: string): HeadlinePart[] {
  const parts: HeadlinePart[] = [];
  let hit = false;
  for (const piece of headline.split(/(<\/?b>)/)) {
    if (piece === '<b>') hit = true;
    else if (piece === '</b>') hit = false;
    else if (piece) parts.push({ text: piece.replace(/&(?:amp|lt|gt|quot);/g, entity => HEADLINE_ENTITIES[entity]!), hit });
  }
  return parts;
}

/**
 * The one sentence every list built from a search shows when the API looked only at the first `rankLimit` passages
 * holding the words (`truncated: true`, ADR-0015 §8 search at size): the search page, the reading view's "Find the
 * record" and "Add a link" on a source (components/SearchCutNotice.tsx). What the list is, and how to get a better
 * one. `found`: whether the list shows anything; a phrase can match none of the passages looked at while more passages
 * hold its words.
 */
export function searchCutSentence(rankLimit: number, found = true): string {
  const n = rankLimit.toLocaleString('en-US');
  return found
    ? `More than ${n} passages contain these words, so these are the best matches among the first ${n} found (mostly the earliest added); add another word to narrow the search.`
    : `More than ${n} passages contain these words and none of the first ${n} found (mostly the earliest added) matches; add another word to narrow the search.`;
}

/**
 * Where a search answer was cut: its `rankLimit` when it says `truncated: true`, else null (not cut, or an API older
 * than the rank limit). The answer carries nothing else about what was not looked at.
 */
export function searchCutAt(answer: { truncated?: boolean; rankLimit?: number } | null | undefined): number | null {
  return answer?.truncated === true && typeof answer.rankLimit === 'number' && answer.rankLimit > 0 ? answer.rankLimit : null;
}

/** Count label that is honest about a capped list. */
export function countLabel(count: number, limit: number): string {
  return count >= limit ? `${limit}+` : String(count);
}

/**
 * Why an encrypted backup (`….ndjson.gz.age`, from the scheduled backup, ADR-0015 §8) is not restored as it is, and what
 * to do. POII never receives the private key that opens it, so the owner decrypts it on their own computer first.
 */
export const ENCRYPTED_BACKUP_HELP =
  'This backup is encrypted, and POII never asks for the private key that opens it. Nothing was changed. Decrypt the file on your own '
  + 'computer first, with the private key you keep offline (for example: age -d -i your-key.txt -o backup.ndjson.gz the-file.age), '
  + 'then choose the decrypted .ndjson.gz file here.';

/**
 * Plain words for the API error codes the UI meets: what went wrong and what to do next (ADR-0014 §3, ADR-0023 §6).
 * Null for a code with no words of its own: the API's message is shown then, with the next step for its kind of
 * failure (`problemWords`). The code itself is never replaced: it stays in `data-code` and under "Technical details".
 */
export function explainCode(code: string): string | null {
  switch (code) {
    case 'workspace_not_empty':
      return 'Restore only works into an empty workspace. This workspace already has data, so nothing was changed. Restore into a clean install instead.';
    case 'confirmed_record_immutable':
      return 'A confirmed record keeps its wording and who said it. To change those, replace it with a new version; its stage and times can still change.';
    case 'authority_required':
      return 'Only a person with authority to confirm can do this: ask one of them, or the workspace owner. Nothing was changed.';
    case 'idempotency_mismatch':
      return 'This request was already sent with different content, so nothing was changed. Reload the page and try again.';
    case 'validation_failed':
      return 'Some values need fixing before this can be saved. Nothing was saved. Correct these and try again:';
    case 'invalid_backup':
    case 'not_a_backup':
      return 'That file is not a POII backup this version can restore. Nothing was changed. Choose a backup file that POII made (.ndjson.gz, or an older .json backup).';
    case 'encrypted':
      return ENCRYPTED_BACKUP_HELP;
    case 'truncated':
      return 'The backup file is incomplete: it was cut short, for example by a download that stopped early. Nothing was changed. Download the backup again.';
    case 'hash_mismatch':
    case 'count_mismatch':
    case 'original_mismatch':
    case 'damaged':
      return 'The backup file was changed or damaged after it was made, so it was not restored. Nothing was changed. Use another copy of the backup.';
    case 'unknown_table':
    case 'unknown_column':
    case 'unsupported_version':
      return 'This backup was made by a newer POII. Update POII first, then restore it. Nothing was changed.';
    case 'too_large':
      return 'This older-format backup is too large to restore in one piece. Make a new backup on the original install and restore that. Nothing was changed.';
    case 'upload_not_complete':
      return 'The backup file has not fully arrived yet. Send it again.';
    case 'attribution_mismatch':
      return 'The role does not fit the person chosen under "Who said it". The role Owner is only for the workspace owner, the role AI assistant only for an AI assistant, and an AI assistant can only speak as AI assistant. Choose a role that fits, or another person, and save again.';
    case 'record_has_confirmed_successor':
      return 'A confirmed record replaced this one, so it cannot be deleted: the history must stay intact. Nothing was changed. Nothing more is needed: it no longer counts as current.';
    case 'last_evidence':
      return 'A record must keep at least one quoted passage, so this one cannot be removed. Nothing was changed. To swap it, add the other passage first, then remove this one.';
    case 'cannot_supersede_rejected':
    case 'record_rejected':
      return 'This record was rejected, so it cannot be confirmed or replaced. Nothing was changed. If it should count after all, save it again as a new record from its source.';
    case 'already_confirmed':
      return 'This record is already confirmed, so there is nothing more to confirm. Reload the page to see it as it is now.';
    case 'folder_cycle':
      return 'A folder cannot go inside itself or inside one of its own folders. Choose a folder outside it, or the top of the project. Nothing was changed.';
    case 'folder_other_project':
      return 'A folder can only move within its own project. To use it in another project, make a folder there and file the sources in it. Nothing was changed.';
    case 'project_name_taken':
      return 'A project with that name already exists. Choose another name, or use the project that is there. Nothing was changed.';
    case 'project_archived':
      return 'This project is archived, so nothing can be filed in it. Choose a project that is in use. Nothing was changed.';
    case 'suggestion_rejected':
      return 'This was rejected before, so it is not suggested again. A person with authority can still add it. Nothing was changed.';
    case 'suggestion_decided':
      return 'Someone decided this suggestion the other way already. A new label or a filing is decided once. Nothing was changed.';
    case 'link_to_itself':
      // The web app's name for the API's 400 on a link from a source to the same source (CreateLinkRequest).
      return 'A source cannot be linked to itself. Choose another source. Nothing was changed.';
    case 'label_name_taken':
      return 'A label of this kind with that name already exists, or was merged into one that does. Choose another name, or use the label that is there. Nothing was changed.';
    case 'label_cycle':
      return 'A topic cannot sit under itself or under one of its own narrower topics, and it cannot merge into one of them. Choose a topic outside it. Nothing was changed.';
    case 'label_merged':
      return 'That label was merged into another one, so it cannot be changed or used any more. Use the label it went into. Nothing was changed.';
    case 'label_archived':
      return 'That label is archived, so it cannot be added to anything new or used by a rule. Unarchive it first, or choose another. Nothing was changed.';
    case 'label_kind_mismatch':
      return 'Only labels of the same kind merge: a tag into a tag, a topic into a topic. To merge a tag into a topic, make the tag a topic first. Nothing was changed.';
    case 'label_not_promotable':
      return 'Only a tag can become a topic. Nothing was changed. A topic is already one; a mention stays a mention.';
    case 'label_merge_self':
      return 'A label cannot merge into itself. Nothing was changed. Choose another label to merge it into.';
    case 'parent_not_topic':
      return 'Only a topic sits under a broader topic, and the broader one must be a topic too. Nothing was changed. Choose a topic to put it under.';
    case 'passage_out_of_range':
      return 'That passage is not in this version of the source. Nothing was changed. Open the source again and select the passage in the version shown.';
    // ADR-0023 §8: a new readable copy from the raw export (app/sources/[id]/readable-copy).
    case 'readable_copy_current':
      return 'This readable copy was already made by the importer POII runs now, so there is nothing to make again. Nothing was changed.';
    case 'raw_export_not_held':
      return 'POII does not hold the raw export of this version, so a new readable copy cannot be made from it. Nothing was changed.';
    case 'not_a_conversation_import':
      return 'This source was not brought in from a ChatGPT or Claude export, so it has no raw export to read again. Nothing was changed.';
    case 'original_missing':
      return 'POII has a record of the raw export, but its bytes are missing from storage. Nothing was made from it and nothing was changed.';
    case 'original_changed':
      return 'The stored raw export is no longer the one POII kept: its bytes changed. Nothing was made from it and nothing was changed.';
    case 'original_unreadable':
      return 'The current importer could not read this raw export, so no new readable copy was made. Nothing was changed.';
    case 'revision_content_exists':
      return 'This text is already an earlier version of the source, so no new version was made. Nothing was changed.';
    case 'revision_changed':
      return 'This source got a newer version while the new readable copy was being made, so nothing was made. Read the newest version and ask again if you still want it.';
    case 'role_not_allowed':
      return 'Your role in this workspace does not allow this. Nothing was changed. The workspace owner can do it, or can change your role.';
    case 'owner_required':
      return 'Only the workspace owner can do this. Nothing was changed. Ask the owner to do it.';
    case 'internal':
      return `POII failed while doing this; it is not something you entered. ${SAVED_WORK_UNCHANGED} ${TRY_AGAIN_OR_REPORT}`;
    case 'api_unreachable':
      return `The POII API is not reachable right now. Nothing was changed. ${TRY_AGAIN_OR_REPORT}`;
    case 'api_timeout':
      return 'The POII API did not answer in time. If you were making a change, check whether it was saved before you try again.';
    default:
      return null;
  }
}

// ----- a problem in plain words (ADR-0014 §3) -------------------------------------------------------

const SAVED_WORK_UNCHANGED = 'What you had saved before was not changed.';
const TRY_AGAIN_OR_REPORT = 'Wait a moment and try again; if it keeps happening, report it with the technical details below.';

/**
 * The three kinds of failure a message tells apart (ADR-0014 §3): something is missing or wrong in what was entered or
 * asked for (`input`), the person is not allowed to do it (`not_allowed`), or POII or a service it uses failed
 * (`failed`).
 */
export type ProblemKind = 'input' | 'not_allowed' | 'failed';

/** What `problemKind` and `problemWords` read of a problem (lib/api.ts `Problem`). */
export type ProblemLike = { code: string; message: string; status?: number; issues?: readonly string[] };

/** Failures of POII or a service that carry no 5xx status: the web app's own codes, and the API's own timeout. */
const FAILED_CODES: ReadonlySet<string> = new Set(['api_unreachable', 'api_timeout', 'unknown_error', 'internal', 'upload_failed', 'accesslobby_unavailable']);
/** Refusals that say the person's role or authority does not reach, whatever status they came with. */
const ROLE_CODES: ReadonlySet<string> = new Set(['authority_required', 'role_not_allowed', 'owner_required', 'forbidden']);

/** Which of the three kinds of failure a problem is, from its code and the status the API answered with. */
export function problemKind(problem: Pick<ProblemLike, 'code' | 'status'>): ProblemKind {
  const status = problem.status ?? 0;
  if (FAILED_CODES.has(problem.code) || status >= 500 || /^http_5\d\d$/.test(problem.code)) return 'failed';
  if (ROLE_CODES.has(problem.code) || status === 401 || status === 403) return 'not_allowed';
  return 'input';
}

/** The opening words of a problem when the page gives none of its own, by kind. */
export function problemTitle(problem: Pick<ProblemLike, 'code' | 'status'>): string {
  switch (problemKind(problem)) {
    case 'failed':
      return problem.code === 'api_timeout' ? 'POII did not answer in time.' : 'POII could not do this.';
    case 'not_allowed':
      return 'You are not allowed to do this.';
    default:
      return 'That did not work.';
  }
}

/**
 * What to do next about a problem `explainCode` has no words for, by its kind: after a failure of POII, that saved
 * work was not changed; after a refusal, who can do it when the code says so; after a mistake, how to put it right.
 * Says only what is known to be true of every problem of that kind.
 */
function nextStep(problem: Pick<ProblemLike, 'code' | 'status'>): string {
  switch (problemKind(problem)) {
    case 'failed':
      return `This is a fault in POII or a service it uses, not in what you entered. ${SAVED_WORK_UNCHANGED} ${TRY_AGAIN_OR_REPORT}`;
    case 'not_allowed':
      return ROLE_CODES.has(problem.code)
        ? 'Nothing was changed. The workspace owner can do this, or can change what you are allowed to do.'
        : 'Nothing was changed.';
    default:
      if (problem.status === 404 || problem.code === 'not_found') {
        return 'It may have been deleted, or the address may be wrong. Go back and open it from its list.';
      }
      if (problem.status === 409) return 'Something else changed first. Reload the page to see how things stand now, then try again.';
      if (problem.status === 429 || problem.code === 'rate_limited' || problem.code === 'too_many_attempts') {
        return 'That was too many tries in a short time. Wait a minute, then try again.';
      }
      return 'Correct this and try again.';
  }
}

export type ProblemWords = {
  kind: ProblemKind;
  /** What went wrong: the plain words for the code, or else the API's own message. */
  what: string;
  /** What to do next, when `what` does not already say it; null otherwise. */
  next: string | null;
  /** True when plain words stand in for the API's message, which then belongs under "Technical details". */
  explained: boolean;
};

/** A problem as a person reads it: what went wrong and what to do next. The code and the request stay for support. */
export function problemWords(problem: ProblemLike): ProblemWords {
  // "Some values need fixing" introduces the list of them; without a list, the message itself says what to fix.
  const plain = problem.code === 'validation_failed' && !problem.issues?.length ? null : explainCode(problem.code);
  return { kind: problemKind(problem), what: plain ?? problem.message, next: plain ? null : nextStep(problem), explained: plain !== null };
}
