'use client';

// "Check before it is sent" for a question of a chat as a short sheet (owner decision 34): in "Ask every time", Send
// opens the sheet over the chat (app/ask/[id]/ChatCheck.tsx), with the full page one link away. Only while scripting is
// on: this field is drawn once the page runs its scripts, and the server action (app/ask/actions.ts) opens the sheet
// only for a form that carries it. Without JavaScript the form has no such field, and Send opens the full page, as
// before. It draws nothing anyone sees.
import { useSyncExternalStore } from 'react';

const nothingToWatch = () => () => {};

export function AskCheckField() {
  // False on the server and while the page hydrates, true from then on.
  const scripted = useSyncExternalStore(nothingToWatch, () => true, () => false);
  return scripted ? <input type="hidden" name="checkIn" value="sheet" /> : null;
}
