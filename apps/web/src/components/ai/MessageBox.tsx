// The message box (ADR-0023 §3, the New look's composer), built once for Home, a new chat (/ask) and a chat: one 26 px
// box with the question field and one row of controls under it: "Look in" (where the page offers it), a quiet button
// that shows the model chosen and opens "How POII answers" and the model, and a round Send. Under the box, one quiet
// line says what the chosen way does; on Home and /ask a row of chips follows ("Find only, no AI" and the starters).
//
// Every field is a plain field of the form around it, so the box works without JavaScript: the model and the ways are
// radio buttons in a native popover, which a button opens without script (popovertarget). What the button and the
// line show follows what is checked by the stylesheet alone (MessageBox.module.css, :has()). A server component: the
// only scripts are the field's (Enter sends, Shift+Enter starts a new line), the form's, and a field that tells the
// server the form was sent with JavaScript, so "Ask every time" opens its check as a short sheet over the chat
// (AskCheckField).
//
// Where the page docks the box on a phone (Home, a chat), `dock` names the page, and the stylesheet draws the box
// compact there: the line under it is not drawn, the chips scroll sideways above it, and Send stays in view.
import type { ReactNode } from 'react';
import type { ChatMode } from '@poii/contracts';
import { SubmitButton } from '@/components/ActionForm';
import { Icon } from '@/components/Icon';
import { howChoice, type AskHow, type ModelChoice } from '@/lib/ai-ask';
import { AskCheckField } from './AskCheckField';
import { AskMessageField } from './AskMessageField';
import m from './MessageBox.module.css';

type Props = {
  /** The question field's id; the ids of the box's other parts start with it. */
  fieldId: string;
  maxLength: number;
  placeholder: string;
  defaultValue?: string;
  /** "Look in" as a control of the form (Home, /ask), or nothing where the page says where POII looks. */
  lookIn?: ReactNode;
  /** The ways the form offers, the one checked first, and the approval mode that covers the chat, for their words. */
  ways: readonly AskHow[];
  consentMode?: 'once' | 'standing';
  /** The chat's mode, for the words of each way (ADR-0024 §13); "From my records" unless said. */
  mode?: ChatMode;
  /** The models to choose from (radio buttons named `model`), or the chat's own, fixed, in words. */
  models: { choices: readonly ModelChoice[] } | { fixed: string | null };
  /** What the popover holds after the models: "How POII answers", notes, links. */
  menu: ReactNode;
  /**
   * Draw "How POII answers" open, in the page under the box, instead of behind its button: where there is something to
   * fill in or to see again (a chat's approval to give, a send that failed).
   */
  menuOpen?: boolean;
  /** Chips under the box: links, or buttons of the form ("Find only, no AI"). */
  chips?: ReactNode;
  /** Send is the quiet one where bringing something in is the page's main action. */
  sendQuiet?: boolean;
  dock?: 'home' | 'chat';
};

/** The words "Find only, no AI" (one label for the code `without_ai`). */
const FIND_ONLY = howChoice('without_ai').label;

export function MessageBox({ fieldId, maxLength, placeholder, defaultValue, lookIn, ways, consentMode, mode = 'records', models, menu, menuOpen = false, chips, sendQuiet = false, dock }: Props) {
  const menuId = `${fieldId}-menu`;
  const lineId = `${fieldId}-line`;
  const choices = 'choices' in models ? models.choices : [];
  // Could the models not be read, the box still asks with the model POII's settings name.
  const fixed = 'fixed' in models ? models.fixed : choices.length ? null : 'The usual model';
  // What the button shows: the model checked, or the chat's own; "Find only, no AI" while that way is checked.
  const now = (
    <>
      {choices.map(choice => (
        <span key={choice.value} className={m.now} data-model={choice.value}>
          <Icon name="sparkle" />
          <span className={m.nowName}>{choice.name}</span>
          {choice.recommended ? <span className={`tag ok ${m.recommended}`}>Recommended</span> : null}
        </span>
      ))}
      {fixed ? (
        <span className={m.now} data-model="fixed">
          <Icon name="sparkle" />
          <span className={m.nowName}>{fixed}</span>
        </span>
      ) : null}
      <span className={m.now} data-how="without_ai">
        <Icon name="search" />
        <span className={m.nowName}>{FIND_ONLY}</span>
      </span>
    </>
  );
  const panel = (
    <>
      {choices.length ? (
        <fieldset className={m.models} data-testid="ask-model">
          <legend>Model</legend>
          {choices.map(choice => (
            <label key={choice.value} className={m.choice} htmlFor={`${fieldId}-model-${choice.value.replace(':', '-')}`}>
              <input
                type="radio"
                id={`${fieldId}-model-${choice.value.replace(':', '-')}`}
                name="model"
                value={choice.value}
                defaultChecked={choice === (choices.find(c => c.recommended) ?? choices[0])}
                data-testid="ask-model-choice"
              />
              <span className={m.choiceName}>{choice.name}</span>
              {choice.recommended ? <span className="tag ok">Recommended</span> : null}
              <span className={m.choiceHint}>{choice.hint}</span>
            </label>
          ))}
        </fieldset>
      ) : null}
      {menu}
    </>
  );
  return (
    <div className={m.box} data-dock={dock} data-testid="message-box">
      {/* The box is the field's frame: its edge, not the field's, has 3:1 against the page (test/wcag.ts). */}
      <div className={m.composer} data-part="composer" data-field-frame={fieldId}>
        <div className={m.grid}>
        <label htmlFor={fieldId} className="visually-hidden">Your question</label>
        <AskMessageField
          id={fieldId}
          maxLength={maxLength}
          placeholder={placeholder}
          defaultValue={defaultValue}
          describedBy={lineId}
          className={m.field}
          rows={2}
        />
        <AskCheckField />
        <div className={m.controls} data-part="controls">
          {lookIn}
          {menuOpen ? (
            <a className={m.modelButton} href={`#${menuId}`} data-testid="ask-menu-button">
              <span className="visually-hidden">How POII answers and the model: </span>
              {now}
            </a>
          ) : (
            <button type="button" className={m.modelButton} popoverTarget={menuId} data-testid="ask-menu-button">
              <span className="visually-hidden">How POII answers and the model: </span>
              {now}
              <Icon name="chevron" />
            </button>
          )}
        </div>
        <span className={m.sendCell}>
          <SubmitButton className={`${m.send} ${sendQuiet ? 'secondary' : ''}`}>
            <Icon name="send" />
            <span className="visually-hidden">Send</span>
          </SubmitButton>
        </span>
        </div>
      </div>
      {menuOpen ? (
        <div id={menuId} className={m.panel} role="group" aria-label="How POII answers and the model" data-testid="ask-menu">
          {panel}
        </div>
      ) : (
        <div id={menuId} popover="auto" className={m.menu} role="group" aria-label="How POII answers and the model" data-testid="ask-menu">
          {/* What the menu holds scrolls on its own, so Done stays at its foot, in the window, however much it holds. */}
          <div className={m.menuBody}>{panel}</div>
          <button type="button" className={`secondary ${m.done}`} popoverTarget={menuId} popoverTargetAction="hide">
            Done
          </button>
        </div>
      )}
      <p className={m.line} id={lineId} data-part="line" data-testid="ask-line">
        {ways.map(how => {
          const words = howChoice(how, consentMode, mode);
          return (
            <span key={how} className={m.lineNow} data-how={how}>
              {words.label}: {words.meaning}{' '}
            </span>
          );
        })}
        At most {maxLength.toLocaleString('en-US')} characters.
        {/* Only where the field's script runs: without it Enter starts a new line, and Send sends. */}
        <span className={m.lineEnter} data-testid="ask-line-enter">
          {' '}Enter sends; Shift+Enter starts a new line.
        </span>
      </p>
      {chips ? (
        <div className={m.chips} data-part="chips" data-testid="ask-chips">
          {chips}
        </div>
      ) : null}
    </div>
  );
}

/**
 * "Look in" (Home, /ask): a native list of where POII looks, named "Look in", drawn as a pill with its name inside.
 * Its options are the page's: the whole workspace and the files it offers.
 */
export function LookIn({ id, testId, describedBy, children }: { id: string; testId?: string; describedBy?: string; children: ReactNode }) {
  return (
    <span className={m.lookIn} data-field-frame={id}>
      <label htmlFor={id} className={m.lookInLabel}>Look in</label>
      <select id={id} name="scopeSourceId" defaultValue="" aria-describedby={describedBy} data-testid={testId} className={m.lookInSelect}>
        {children}
      </select>
      <Icon name="chevron" />
    </span>
  );
}

/** "Find only, no AI" under the box: sends the same form, answered without AI whatever is chosen under the model. */
export function FindOnlyChip() {
  return (
    <SubmitButton className={`secondary chip ${m.chip}`} name="findOnly" value="1">
      <Icon name="search" />
      {FIND_ONLY}
    </SubmitButton>
  );
}

/** A starter under the box: a plain link, so it works without JavaScript. */
export function StarterChip({ href, icon, children }: { href: string; icon: 'clock' | 'decisions'; children: ReactNode }) {
  return (
    <a className={`chip ${m.chip}`} href={href}>
      <Icon name={icon} />
      {children}
    </a>
  );
}
