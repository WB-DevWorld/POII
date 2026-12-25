'use client';

import { createContext, useContext, type ReactNode } from 'react';
import { SubmitButton } from './ActionForm';

// "Save and confirm", beside "Save for review" where a new record is written: one press for someone who has read the
// words and may confirm them. It is the form's second submit button, with a name and a value, so it works without
// JavaScript and Enter in a field still saves for review. The server saves first and confirms after (app/actions.ts).
//
// Nothing is confirmed later or on its own: a form that could not be sent keeps only its typed text on the device
// (app/offline/DraftForm.tsx), never which button was pressed, so the person chooses again when it is sent.
const MayConfirm = createContext(false);

/** Says whether the person may confirm to the forms inside (components/CandidateForm.tsx). */
export function MayConfirmHere({ allowed, children }: { allowed: boolean; children: ReactNode }) {
  return <MayConfirm.Provider value={allowed}>{children}</MayConfirm.Provider>;
}

/** The button; nothing for someone who may not confirm. */
export function SaveAndConfirm() {
  return useContext(MayConfirm) ? (
    <SubmitButton className="secondary" name="then" value="confirm">
      Save and confirm
    </SubmitButton>
  ) : null;
}
