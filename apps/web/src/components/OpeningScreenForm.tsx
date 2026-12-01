import type { PersonSettings } from '@poii/contracts';
import { saveOpeningScreenAction } from '@/app/files/actions';
import type { Result } from '@/lib/api';
import { openingScreenTerms } from '@/lib/labels';
import { ActionForm, SubmitButton } from './ActionForm';
import { ProblemNotice } from './ProblemNotice';

// The opening screen (ADR-0015 §1 and §5): which screen "/" shows this person. Start or Files and folders; Ask POII
// is shown, switched off, with the reason, until it is built (ADR-0015 §2, step 7). Whatever is chosen, Start stays
// in the menu (lib/navigation.ts).
export function OpeningScreenForm({ settings }: { settings: Result<PersonSettings> }) {
  if (!settings.ok) {
    return (
      <div className="card stack" data-testid="opening-screen">
        <h2>Where POII opens</h2>
        <ProblemNotice problem={settings.problem} title="Your settings could not be loaded." />
      </div>
    );
  }
  const current = settings.data.openingScreen;
  return (
    <div className="card stack" data-testid="opening-screen">
      <h2>Where POII opens</h2>
      <ActionForm action={saveOpeningScreenAction} aria-label="Where POII opens" testId="opening-screen-form">
        <fieldset>
          <legend>Open POII on</legend>
          <label className="check">
            <input type="radio" name="openingScreen" value="start" defaultChecked={current === 'start'} data-code="start" />{' '}
            {openingScreenTerms.start.label}: bring something in, continue reading, see what is decided
          </label>
          <label className="check">
            <input type="radio" name="openingScreen" value="files" defaultChecked={current === 'files'} data-code="files" />{' '}
            {openingScreenTerms.files.label}: projects, folders and saved views
          </label>
          <label className="check">
            <input type="radio" name="openingScreen" value="ask" disabled aria-describedby="opening-ask-why" data-code="ask" />{' '}
            {openingScreenTerms.ask.label}
          </label>
          <p className="hint" id="opening-ask-why">
            Ask POII, the chat, is not built yet, so it cannot be chosen.
            {current === 'ask' ? ' Until it is, POII opens on Start.' : ''}
          </p>
        </fieldset>
        <div className="row actions">
          <SubmitButton>Save</SubmitButton>
        </div>
        <p className="hint">Whichever you choose, Start stays in the menu, and the POII mark at the top opens the screen you choose here.</p>
      </ActionForm>
    </div>
  );
}
