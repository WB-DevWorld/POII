import type { PersonSettings } from '@poii/contracts';
import { saveOpeningScreenAction } from '@/app/files/actions';
import type { Result } from '@/lib/api';
import { openingScreenTerms } from '@/lib/labels';
import { ActionForm, SubmitButton } from './ActionForm';
import { ProblemNotice } from './ProblemNotice';

// The opening screen (ADR-0015 §1 and §5): which screen "/" shows this person. Home (code `start`), Files and folders, or Ask POII
// (ADR-0020 §9). Whatever is chosen, Home stays in the menu (lib/navigation.ts).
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
            {openingScreenTerms.start.label}: ask, bring something in, carry on where you stopped
          </label>
          <label className="check">
            <input type="radio" name="openingScreen" value="files" defaultChecked={current === 'files'} data-code="files" />{' '}
            {openingScreenTerms.files.label}: projects, folders and saved views
          </label>
          <label className="check">
            <input type="radio" name="openingScreen" value="ask" defaultChecked={current === 'ask'} data-code="ask" />{' '}
            {openingScreenTerms.ask.label}: ask a question, answered from what you decided
          </label>
        </fieldset>
        <div className="row actions">
          <SubmitButton>Save</SubmitButton>
        </div>
        <p className="hint">Whichever you choose, Home stays in the menu, and the POII mark at the top opens the screen you choose here.</p>
      </ActionForm>
    </div>
  );
}
