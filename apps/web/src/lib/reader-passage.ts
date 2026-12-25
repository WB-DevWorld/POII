// What the Reader says about a passage a link points to (`?start=<a>&end=<b>`, ADR-0023 §5). Where it is in the text and on
// which page is worked out in packages/contracts/src/reader/passage.ts, which the API and this app share. Pure, no React.
import type { ReadingPageView } from '@poii/contracts';
import { STATED_NAME_MAX, type PassagePlace } from '@poii/contracts/reader';

export { passageRequest, placePassage, type PassagePiece, type PassagePlace, type PassageRequest } from '@poii/contracts/reader';

/** What the words need of a placed passage; `messages` needs only the first and the last it runs over. */
export type PlacedPassage = Pick<PassagePlace, 'near' | 'anchor' | 'speakerLine' | 'messages' | 'earlierPage' | 'laterPage'>;

/** Whether the highlighted words are the whole passage, on one page: nothing to explain. */
export function passageExact(place: PlacedPassage, cutAtEnd: boolean): boolean {
  return !place.near && !place.speakerLine && !cutAtEnd && place.earlierPage === null && place.laterPage === null;
}

/**
 * What to say, in plain words, when the passage cannot be shown exactly as the link names it. Empty when it can.
 * The parts on other pages are said by the page itself, with their links.
 */
export function passageNotes(place: PlacedPassage, cutAtEnd: boolean): string[] {
  const notes: string[] = [];
  if (place.near) {
    if (place.anchor === null) notes.push('This version has no text to show it in.');
    else if (place.speakerLine) {
      notes.push('The passage is a line that names who is speaking. The Reader shows such a line as the heading of a message, not as text, so nothing is highlighted. The text next to it is marked “Nearest place”.');
    } else {
      notes.push('The passage holds no words: it is blank space or layout marks in the stored text, so nothing is highlighted. The text next to it is marked “Nearest place”.');
    }
  } else if (place.speakerLine) {
    const [from, to] = [place.messages[0], place.messages[place.messages.length - 1]];
    notes.push(
      place.messages.length > 1
        ? `The passage runs from message ${from} into message ${to}. The lines between them that name who is speaking are part of it; the Reader shows those as message headings, so they are not highlighted.`
        : 'Part of the passage is a line that names who is speaking. The Reader shows that line as the heading of the message, so it is not highlighted.',
    );
  }
  if (cutAtEnd) notes.push('The link names more text than this version holds; the passage is shown up to the end of the text.');
  return notes;
}

/** Where the passage is, for the notice: "in message 3", "in messages 3 to 5", or nothing for a document. */
export function passageWhere(place: PlacedPassage): string {
  if (!place.messages.length) return '';
  const [from, to] = [place.messages[0], place.messages[place.messages.length - 1]];
  return from === to ? `in message ${from}` : `in messages ${from} to ${to}`;
}

/** What the written name of a marked passage is read from: parts of `ReadingPageView`. */
export type WrittenNameView = {
  source: { kind: ReadingPageView['source']['kind']; origin: Record<string, unknown> };
  format: ReadingPageView['format'];
  opened: { message: NonNullable<ReadingPageView['opened']>['message'] } | null;
};

/**
 * The name of who wrote the marked passage, exactly as the source writes it, to offer as a record's `statedName`; null
 * when the source gives none. Only a passage inside one message has one, and only where the text itself names the
 * speaker: in a chat POII laid out (an import, a saved chat, a hooked session, an Ask POII chat) the line above a message
 * is POII's own wording ("Account user (ChatGPT export)"), not a name written in the source. A name too long to keep is
 * not cut: there is none to offer. It says nothing of who that person is, and chooses no "Who said it".
 */
export function writtenSpeakerName(view: WrittenNameView): string | null {
  const message = view.opened?.message;
  if (!message?.whole || view.format !== 'conversation_import') return null;
  if (view.source.kind === 'chat' || typeof view.source.origin.importedFrom === 'string') return null;
  const name = message.speaker;
  return name.trim() && name.length <= STATED_NAME_MAX && !/[\p{Cc}\u2028\u2029]/u.test(name) ? name : null;
}
