// ADR-0020 §7 and §9: the mode line of an Ask POII form, "How POII answers". One radio button per way the person may
// choose (lib/ai-ask.ts howChoices), each with its meaning; under "Ask once" the scope of the approval it gives (this
// chat, the task, the provider and model, the material, its own spending limit, USD 1.00 unless changed, and its end, 24
// hours unless changed). Plain fields of the form around it, so it works without JavaScript; the stylesheet shows the
// approval's fields only while "Ask once" is chosen. A server component: no script of its own. In the message box
// (MessageBox.tsx) it sits under the models, behind the model button; "Find only, no AI" is its last choice.
//
// An approval is ADR-0019's: to send and to spend within its scope. It confirms nothing: no record is approved here.
//
// ADR-0024 §13: a chat of "Work with a model" has the same choices in its own words (`mode`). On /ask both modes' choices
// are in one form, each under its mode, so the second set posts under names of its own (`names`) and carries test ids of
// its own (`testPrefix`). Its "Ask once" approves on "Check before it is sent", so it carries no approval fields here.
import type { ChatMode } from '@poii/contracts';
import s from '@/app/ask/ask.module.css';
import type { ExpiryChoice } from '@/lib/ai-consent';
import { howChoice, type AskHow } from '@/lib/ai-ask';

/** A model of the work part's own select on /ask (the records' model is chosen in the message box, MessageBox.tsx). */
export type ModelOption = { value: string; label: string; disabled: boolean };

/** What "Ask once" approves, in words, and the defaults of its limit and its end. */
export type ApprovalFacts = {
  /** "The chat this question starts" or "This chat". */
  chat: string;
  /** "Whole workspace", or "One source: <title>". */
  material: string;
  /** The provider and model in words on a chat page; null where the form's models choose them. */
  model: string | null;
  perRequestMax: string | null;
  left: string | null;
  ceilingDefault: string;
  maxCeiling: string;
  expiry: ExpiryChoice[];
  /** The chat's earlier approval for this provider, which approving again replaces. */
  replaces?: string;
};

type Props = {
  /** Makes the ids of this form's fields unique on the page. */
  idPrefix: string;
  choices: AskHow[];
  checked: AskHow;
  /** The approval in force that covers the chat (`consent`). */
  consent: { id: string; mode: 'once' | 'standing' } | null;
  /** On /ask, where another model may be chosen: what that approval covers, in words ("Anthropic · Standard"). */
  consentCovers?: string | null;
  /**
   * A provider and model select of its own, posted under `names.model`: only the work part of /ask (ADR-0024 §13) has one.
   * Elsewhere the model is the message box's (MessageBox.tsx) or the chat's.
   */
  models?: { options: ModelOption[]; selected: string } | null;
  approval: ApprovalFacts | null;
  /** The chat's mode, for the words of each choice (ADR-0024); "From my records" unless said. */
  mode?: ChatMode;
  /** The names the fields post under; `how`, `model` and `consentId` unless said. */
  names?: { how: string; model: string; consentId: string };
  /** The start of the fields' test ids; `ask` unless said. */
  testPrefix?: string;
};

const NAMES = { how: 'how', model: 'model', consentId: 'consentId' };

export function AskHowFields({ idPrefix, choices, checked, consent, consentCovers, models, approval, mode = 'records', names = NAMES, testPrefix = 'ask' }: Props) {
  const id = (name: string) => `${idPrefix}-${name}`;
  return (
    <fieldset className={s.how} data-testid={`${testPrefix}-how`} data-checked={checked}>
      <legend>How POII answers</legend>
      {choices.map(how => {
        const words = howChoice(how, consent?.mode, mode);
        return (
          <div key={how}>
            <label className={s.choice} htmlFor={id(`how-${how}`)}>
              <input
                type="radio"
                id={id(`how-${how}`)}
                name={names.how}
                value={how}
                defaultChecked={how === checked}
                aria-describedby={id(`how-${how}-meaning`)}
                data-testid={`${testPrefix}-how-choice`}
                data-how={how}
              />
              {words.label}
            </label>
            <p className={s.meaning} id={id(`how-${how}-meaning`)}>
              {words.meaning}
              {how === 'consent' && consentCovers ? ` It covers ${consentCovers}; another provider or model needs another way.` : ''}
            </p>
          </div>
        );
      })}
      {consent && choices.includes('consent') ? <input type="hidden" name={names.consentId} value={consent.id} /> : null}

      {models && choices.some(how => how !== 'without_ai') ? (
        <div className={s.model}>
          <label htmlFor={id('model')}>Provider and model</label>
          <select id={id('model')} name={names.model} defaultValue={models.selected} data-testid={`${testPrefix}-model`} aria-describedby={id('model-hint')}>
            {models.options.map(option => (
              <option key={option.value} value={option.value} disabled={option.disabled}>
                {option.label}
              </option>
            ))}
          </select>
          <p className="hint" id={id('model-hint')}>
            The chat keeps this provider and model for every question; a different one asks for approval again.
          </p>
        </div>
      ) : null}

      {approval && choices.includes('approve') ? (
        <div className={s.approval} data-testid="ask-approval">
          <p>What you approve</p>
          <dl className="meta" data-testid="ask-approval-scope">
            <div>
              <dt>For</dt>
              <dd>{approval.chat}</dd>
            </div>
            <div>
              <dt>Task</dt>
              <dd data-code="ask">Ask POII</dd>
            </div>
            <div>
              <dt>Provider and model</dt>
              <dd data-testid="ask-approval-model">{approval.model ?? 'The one chosen above'}</dd>
            </div>
            <div>
              <dt>What it may draw on</dt>
              <dd data-testid="ask-approval-material">{approval.material}</dd>
            </div>
            {approval.perRequestMax ? (
              <div>
                <dt>The most one question can cost</dt>
                <dd>{approval.perRequestMax}</dd>
              </div>
            ) : null}
            {approval.left ? (
              <div>
                <dt>Left today and this month</dt>
                <dd>{approval.left}</dd>
              </div>
            ) : null}
          </dl>
          {approval.replaces ? <input type="hidden" name="replaces" value={approval.replaces} /> : null}
          <label htmlFor={id('ceiling')}>Its own spending limit, in US dollars</label>
          <input
            id={id('ceiling')}
            name="ceiling"
            inputMode="decimal"
            autoComplete="off"
            maxLength={12}
            defaultValue={approval.ceilingDefault}
            aria-describedby={id('ceiling-hint')}
            data-testid="ask-ceiling"
          />
          <p className="hint" id={id('ceiling-hint')}>
            POII stops sending under this approval before it would pass this amount. Whole cents from $0.01 to {approval.maxCeiling}; leave it
            empty for no limit of its own. It never raises the daily or monthly limit.
          </p>
          <label htmlFor={id('expiry')}>It ends after</label>
          <select id={id('expiry')} name="expiry" defaultValue={String(approval.expiry.find(c => c.isDefault)?.hours ?? '')} data-testid="ask-expiry">
            {approval.expiry.map(choice => (
              <option key={choice.hours} value={choice.hours}>
                {choice.label}
              </option>
            ))}
          </select>
          <p className="hint">
            An approval lets POII send and spend within this scope. It confirms nothing: what POII proposes waits for a person. Material
            marked never send to AI is never sent, whatever an approval says.
          </p>
        </div>
      ) : null}
    </fieldset>
  );
}
