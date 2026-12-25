// Fixed success notices shown after a redirect (`?notice=<key>`). The URL only ever carries the key.
const notices: Record<string, string> = {
  created: 'Saved.',
  // After "Save source" (paste or upload) the source opens in the reading view, where the next step happens.
  'created-read': 'Saved. Select a passage to mark a decision.',
  // Added from a project's page, but the filing in that project failed: the source itself is kept.
  'created-not-filed': 'Saved, but it could not be filed in the project. File it from All files and folders.',
  deduplicated:
    'This content was already imported, so POII returned the existing source instead of creating a duplicate. Nothing new was stored.',
  'deduplicated-never-send':
    'This content was already in POII, so nothing new was stored. You marked it "never send to AI", so the existing source is now never sent to AI, and neither is anything that quotes it. The stricter choice always wins.',
  revision: 'New revision saved. POII looked for every quoted passage in it again and marked each one unchanged, moved or not found.',
  // ADR-0025: after a file is brought in and its reading job ends (app/sources/new/file/[job]). What was read, and
  // what was not, is said on the Reader itself.
  'file-read': 'Saved. POII keeps the file unchanged and read its text. Select a passage to mark a decision.',
  'file-read-in-part': 'Saved. POII keeps the file unchanged and read the text it holds. The parts with no text are named here.',
  'file-not-read': 'Saved. POII keeps the file unchanged, but did not read it. Why is said here.',
  'file-name-disagrees':
    'Saved. The file’s name says one kind of file and its content another: POII went by its content, and keeps the file unchanged.',
  'file-revision': 'New version of the file saved. POII looked for every quoted passage in it again and marked each one unchanged, moved or not found.',
  'file-same': 'This is the same file as the newest version of this source, so nothing new was stored.',
  updated: 'Source updated.',
  deleted: 'Deleted.',
  edited: 'Changes saved as a new version.',
  confirmed: 'Confirmed. Your name and the time were recorded with it.',
  'confirmed-replacing':
    'Confirmed, replacing the earlier decision you chose. Your name, the time and any reason you gave were recorded; the earlier decision is kept for history and no longer counts as current.',
  // A decision confirmed without naming an earlier one, while others count as decided: both now count. The page adds
  // a link to choose which one it replaces, when it does (noticeLinkText).
  'confirmed-others': 'Confirmed. Your name and the time were recorded with it. Does this replace an earlier decision?',
  // "Choose which" (replaceEarlierAction): the decision it started from was replaced by another before the press.
  'saved-replaced-meanwhile':
    'Nothing was confirmed: the decision you started from was replaced by another one meanwhile. Its words were saved here as a suggestion, which waits for review.',
  // "Save and confirm": the record was saved, and confirming it did not go through.
  'saved-not-confirmed':
    'Saved, but POII could not finish confirming it. The record is kept: check its state here, and confirm it if it still awaits review.',
  'saved-confirm-not-allowed':
    'Saved for review, but not confirmed: your access does not let you confirm records. Someone with authority confirms or rejects it.',
  marked: 'Saved for review and marked in the text. Nobody has confirmed it yet.',
  sample:
    'This is a made-up sample conversation. One suggestion is already marked: open its label and confirm it. Then select the open question at the end and mark it yourself.',
  'sample-replaced':
    'This is a made-up sample conversation. One suggestion is already marked: open its label and confirm it. Then read on: a later message changes the day. Mark that decision too, and say that it replaces the first.',
  rejected: 'Rejected. The reason was recorded and the record is kept for history.',
  status: 'Stage updated.',
  'evidence-added': 'Passage added as evidence. The change is in the record’s history.',
  'evidence-removed': 'Passage removed from the evidence. The change is in the record’s history.',
  superseding:
    'Replacement saved for review. The record it replaces stays current until someone with authority confirms the replacement.',
  // Files and folders (ADR-0015 §5). Filing, moving and taking out never change a source or its records.
  'project-created': 'Project created. Add folders to it, or file sources in it from their details.',
  'project-created-never-send': 'Project created. Anything filed in it is never sent to AI, and neither is anything that quotes it.',
  'folder-created': 'Folder created.',
  'folder-renamed': 'Folder renamed.',
  'folder-moved': 'Folder moved, with everything in it. No source changed.',
  'folder-removed': 'Folder removed, with the folders inside it. Their sources are kept and stay in the project.',
  filed: 'Filed. The source itself did not change.',
  'filed-never-send':
    'Filed. This project never sends its sources to AI, so this source is now never sent to AI, and neither is anything that quotes it. The stricter choice always wins.',
  'home-set': 'Home project changed. The source itself did not change.',
  unfiled: 'Taken out. The source is kept unchanged and can still be found by search and in its other places.',
  // People (ADR-0016): someone joined by an invitation link and is signed in with the login they chose.
  joined: 'Welcome. You have joined POII and are signed in with the login you chose.',
  'opening-start': 'Saved. POII opens on Home.',
  'opening-files': 'Saved. POII opens on Files and folders. Home stays in the menu.',
  'opening-ask': 'Saved. POII opens on Ask POII. Home stays in the menu.',
  // Ask POII (ADR-0020 §5, §4). Nothing on its pages confirms a record.
  'ask-proposed': 'Saved as a candidate, awaiting review. Nobody has confirmed it: a person with authority confirms or rejects it in the review queue or the reading view.',
  'ask-scope-saved': 'Saved what the model may read in this chat. What it already read stays in the chat and is sent again with later questions.',
  'ask-scope-widened':
    'Saved what the model may read in this chat. It may now read more than you approved, so POII asks you again before it sends.',
  'ask-scope-same': 'Nothing changed: the chat may read what it could before.',
  'ask-top':
    'This chat now uses the most capable model. Your last question is back in the message box; nothing was sent. POII asks for approval again before it sends with the new model.',
  // Topics, tags, mentions and rules (ADR-0015 §6). None of them changes a source, a revision or a record.
  'label-created': 'Label created.',
  'label-saved': 'Label saved.',
  'label-moved': 'Topic moved, with its narrower topics.',
  'label-promoted': 'The tag is a topic now. Everything it was on keeps it.',
  'label-merged': 'Merged. Everything the old label was on moved here, and its name is a synonym now. The old label leads here.',
  'label-archived': 'Archived. It is hidden from the lists and cannot be added to anything new; where it already is, it stays.',
  'label-unarchived': 'Unarchived. It can be used again.',
  'label-added': 'Label added. The source itself did not change.',
  'tag-created-added': 'New tag created and added. The source itself did not change.',
  'passage-labelled': 'Label added to the passage. The source itself did not change.',
  'tag-created-passage-labelled': 'New tag created and added to the passage. The source itself did not change.',
  'passage-label-suggested':
    'Label suggested for the passage. A person with authority confirms or rejects it. The source itself did not change.',
  'label-removed': 'Label taken off. The source itself did not change.',
  'suggestion-confirmed': 'Confirmed. The label is on it now.',
  'suggestion-rejected': 'Rejected. The same suggestion will not come back.',
  // Organising suggestions (ADR-0021 §7): who suggested each one stays recorded, apart from who decided it.
  'suggestion-label-created': 'Confirmed. The new label was created and is on it now. The AI that suggested it stays recorded, apart from you.',
  'suggestion-filed': 'Filed, as suggested. The source itself did not change.',
  'suggestion-filed-never-send':
    'Filed, as suggested. That project never sends its sources to AI, so this source is now never sent to AI, and neither is anything that quotes it. The stricter choice always wins.',
  'suggestions-confirmed': 'Confirmed: the labels are on, the new labels created and the sources filed. Who suggested each one stays recorded, apart from you.',
  'suggestions-rejected': 'Rejected. The same suggestions will not come back.',
  'suggestions-partly':
    'Some could not be decided: a label or project was archived since, a new label or filing was decided already, or its source is gone. The rest were decided as you asked. What still waits is listed.',
  'suggestions-never-send':
    'Decided. A filing put a source in a project that never sends its sources to AI, so that source is now never sent to AI, and neither is anything that quotes it. The stricter choice always wins.',
  'rule-created': 'Rule created and applied to every source it matches. What it did is marked “by rule”, and it now applies to every new source.',
  'rule-run': 'Applied again to every source it matches. What it did before stays.',
  'rule-on': 'Rule turned on. It applies to every new source from now on.',
  'rule-off': 'Rule turned off. It leaves new sources alone; what it did stays until you undo it.',
  'rule-undone': 'Undone. What the rule did is taken out and the rule is off. Sources, records and what people did are unchanged.',
  'rule-removed': 'Rule deleted. What it did was taken out first. Sources, records and what people did are unchanged.',
};

/** Notices that ask the reader to notice a consequence: shown as a warning, not a plain confirmation. */
export const warningNotices = new Set([
  'deduplicated', 'deduplicated-never-send', 'filed-never-send', 'confirmed-others', 'created-not-filed', 'file-name-disagrees', 'file-same',
  'suggestion-filed-never-send', 'suggestions-partly', 'suggestions-never-send',
  'saved-not-confirmed', 'saved-confirm-not-allowed', 'saved-replaced-meanwhile',
]);

/** The words of the link a page puts after a notice that asks for one more step (PageNotice `link`). */
export const noticeLinkText: Record<string, string> = { 'confirmed-others': 'Choose which' };

export function noticeText(key: string | string[] | undefined): string | null {
  if (typeof key !== 'string') return null;
  return notices[key] ?? null;
}

export function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const RECORD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const LIST_FILTERS = new Set(['kind', 'reviewState', 'lifecycleStatus', 'offset']);

/**
 * Back to the records list a confirm or reject was made from, with its filters and the notice. Only `/records` with
 * the list's own filters (plain words and numbers) is ever accepted, so the address can lead nowhere else. Null for
 * anything else: the action then goes back to the record, as before. `record`: the record the notice is about, kept
 * when it is an id (`?record=`), so the notice can lead to it.
 */
export function recordsListReturn(back: string, notice: string, record?: string): string | null {
  if (!/^\/records(\?[A-Za-z0-9_=&-]*)?$/.test(back) || !/^[a-z-]+$/.test(notice)) return null;
  const query = new URLSearchParams(back.slice('/records'.length).replace(/^\?/, ''));
  const kept = new URLSearchParams();
  for (const [key, value] of query) if (LIST_FILTERS.has(key)) kept.set(key, value);
  kept.set('notice', notice);
  if (record && RECORD_ID.test(record)) kept.set('record', record.toLowerCase());
  return `/records?${kept.toString()}`;
}

/** `?addTo=<record id>`: the record a passage is being picked for. Anything that is not an id is ignored. */
export function addToParam(value: string | string[] | undefined): string | undefined {
  const id = first(value);
  return id && RECORD_ID.test(id) ? id.toLowerCase() : undefined;
}
