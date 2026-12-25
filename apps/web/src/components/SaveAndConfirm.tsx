import { SubmitButton } from './ActionForm';

// "Save and confirm", beside "Save for review" where a new record is written: one press for someone who has read the
// words and may confirm them. It is the form's second submit button, with a name and a value, so it works without
// JavaScript and Enter in a field still saves for review. The server saves first and confirms after (app/actions.ts).
//
// Nothing is confirmed later or on its own: a form that could not be sent keeps only its typed text on the device
// (app/offline/DraftForm.tsx), never which button was pressed, so the person chooses again when it is sent.
//
// It is made on the server and handed to the form, so it adds nothing to the Reader's script. The page shows it only to
// someone who may confirm.
export function SaveAndConfirm() {
  return (
    <SubmitButton className="secondary" name="then" value="confirm">
      Save and confirm
    </SubmitButton>
  );
}
