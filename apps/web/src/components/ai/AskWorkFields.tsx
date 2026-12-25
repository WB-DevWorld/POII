// ADR-0024 §13: the parts of an Ask POII message box that "Work with a model" adds. "Look in" (what files the model may
// ask POII to read: what the person attaches or names, one project, one folder, or everything except never-send), the
// earlier chats it may read (none unless the person says so), "Attach" (a file field: a form posts it as multipart, so
// it works without JavaScript), "Your own instructions" in a native disclosure, and the most one question may cost.
// Plain fields of the form around it; a server component with no script of its own. Each part is optional, so the
// chat's own message box shows only Attach and the instructions (its scope is changed on its own page).
//
// Nothing here sends or reads anything: the API checks the scope, never-send and the limits again when the model asks.
import s from '@/app/ask/ask.module.css';
import { MODE_LINES, type LookInGroup } from '@/lib/ai-work';
import { FILE_ACCEPT } from '@/lib/file-parts';
import { chatChatsScopeTerms, chatFilesScopeTerms, chatModeTerms, codeTitle, labelOf } from '@/lib/labels';

type Props = {
  /** Makes the ids of this form's fields unique on the page. */
  idPrefix: string;
  /** "Look in" and the files already named (a chat started from a file's Reader names it); null where the scope is not chosen. */
  lookIn: { groups: LookInGroup[]; selected: string; named: ReadonlyArray<{ id: string; title: string }>; editable?: boolean } | null;
  /** The earlier chats: the person's own, and what is chosen now; null where they are not chosen. */
  chats: { own: ReadonlyArray<{ id: string; title: string }>; kind: 'none' | 'named' | 'mine'; named: readonly string[]; max: number } | null;
  /**
   * "Attach", with its limits in words: files per message, the most a text file holds, the most the form sends together;
   * null where nothing may be attached.
   */
  attach: { perMessage: number; maxMb: number; formMb: number } | null;
  /** "Your own instructions", with the text set now; null where they are not offered. */
  instructions: { value: string; max: number } | null;
  /** The most one question may cost; null where it is not set here. */
  turnLimit: { value: string; max: string } | null;
};

export function AskWorkFields({ idPrefix, lookIn, chats, attach, instructions, turnLimit }: Props) {
  const id = (name: string) => `${idPrefix}-${name}`;
  return (
    <div className={s.work} data-testid="ask-work-fields">
      {lookIn || chats ? (
        <fieldset className={s.scope} data-testid="ask-work-scope">
          <legend>What the model may read</legend>
          {lookIn ? (
            <>
              <label htmlFor={id('look-in')}>Look in</label>
              <select id={id('look-in')} name="lookIn" defaultValue={lookIn.selected} aria-describedby={id('look-in-hint')} data-testid="ask-look-in">
                {lookIn.groups.map(group => (
                  <optgroup key={group.label} label={group.label}>
                    {group.options.map(option => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
              <p className="hint" id={id('look-in-hint')}>
                {labelOf(chatFilesScopeTerms, 'named')}: the model reads only the files you attach or name. A folder or a project is read as it is at
                each read: files filed there later are included. Anything marked never send to AI is never read, also when the model asks for it.
              </p>
              {lookIn.named.length && lookIn.editable ? (
                <fieldset className={s.chatsPick} data-testid="ask-work-named">
                  <legend>Named for this chat</legend>
                  {lookIn.named.map(file => (
                    <label key={file.id} className="check">
                      <input type="checkbox" name="namedSourceIds" value={file.id} defaultChecked /> {file.title}
                    </label>
                  ))}
                  <p className="hint">Clear a file to leave it out from now on. What the model already read of it stays in the chat.</p>
                </fieldset>
              ) : lookIn.named.length ? (
                <div data-testid="ask-work-named">
                  <p className={s.namedHead}>Named for this chat:</p>
                  <ul className={s.named}>
                    {lookIn.named.map(file => (
                      <li key={file.id}>
                        <input type="hidden" name="namedSourceIds" value={file.id} />
                        {file.title}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </>
          ) : null}
          {chats ? (
            <fieldset className={s.chatsPick} data-testid="ask-work-chats">
              <legend>Earlier chats</legend>
              {(['none', 'named', 'mine'] as const).map(kind => (
                <label key={kind} className="check" title={codeTitle(chatChatsScopeTerms, kind)}>
                  <input type="radio" name="chats" value={kind} defaultChecked={chats.kind === kind} data-testid="ask-work-chats-choice" data-kind={kind} />{' '}
                  {labelOf(chatChatsScopeTerms, kind)}
                </label>
              ))}
              {chats.own.length ? (
                <div className={s.chatList} data-testid="ask-work-chat-list">
                  <p className="hint">The chats you name (at most {chats.max}). Only your own chats are offered.</p>
                  {chats.own.map(chat => (
                    <label key={chat.id} className="check">
                      <input type="checkbox" name="chatIds" value={chat.id} defaultChecked={chats.named.includes(chat.id)} /> {chat.title}
                    </label>
                  ))}
                </div>
              ) : (
                <p className="hint">You have no earlier chats to name.</p>
              )}
              <p className="hint">
                An earlier chat is read only when the model asks for it. What an earlier answer said is labelled as an answer, never as a record.
              </p>
            </fieldset>
          ) : null}
        </fieldset>
      ) : null}

      {attach ? (
        <div className={s.attach}>
          <label htmlFor={id('attach')}>Attach</label>
          <input type="file" id={id('attach')} name="attach" multiple accept={FILE_ACCEPT} aria-describedby={id('attach-hint')} data-testid="ask-attach" />
          <p className="hint" id={id('attach-hint')}>
            Up to {attach.perMessage} files, at most {attach.formMb} MB together: text (each at most {attach.maxMb} MB), PDFs, Word, PowerPoint and
            Excel files, and pictures. POII reads a PDF or an office file before the message is sent, and only its text is ever sent, never the file
            itself. An attached file is sent with this message, and becomes a file in Files and folders, stated by you, that everyone who may read
            this workspace can read.
          </p>
        </div>
      ) : null}

      {instructions ? (
        <details className={s.own} open={!!instructions.value} data-testid="ask-own-fold">
          <summary className="fold">Your own instructions</summary>
          <label htmlFor={id('instructions')}>Your own instructions for this chat (optional)</label>
          <textarea
            id={id('instructions')}
            name="instructions"
            rows={3}
            maxLength={instructions.max}
            defaultValue={instructions.value}
            aria-describedby={id('instructions-hint')}
            className={s.messageField}
            data-testid="ask-own-instructions"
          />
          <p className="hint" id={id('instructions-hint')}>
            How to answer, what to focus on, which language: at most {instructions.max.toLocaleString('en-US')} characters. They are sent with every
            message of this chat while they are set, and they never change what the model may read, the model or the limits. Leave the box empty
            to clear them.
          </p>
        </details>
      ) : null}

      {turnLimit ? (
        <div className={s.limit}>
          <label htmlFor={id('turn-limit')}>The most one question may cost, in US dollars</label>
          <input
            id={id('turn-limit')}
            name="turnLimit"
            inputMode="decimal"
            autoComplete="off"
            maxLength={8}
            defaultValue={turnLimit.value}
            aria-describedby={id('turn-limit-hint')}
            data-testid="ask-turn-limit"
          />
          <p className="hint" id={id('turn-limit-hint')}>
            POII sets this much aside before the first step of a question and never spends more on it; what is not used is given back. Whole cents
            up to {turnLimit.max}. It never raises the daily or monthly limit.
          </p>
        </div>
      ) : null}
    </div>
  );
}

/**
 * The mode of a new chat (ADR-0024 §13): two plain choices side by side, drawn as one switch over the message box, and in
 * one line under them what the chosen one does. Radio buttons, so it works without JavaScript; the stylesheet shows the
 * line of the one checked (ask.module.css, .modes), and both where a browser has no :has().
 */
export function AskModeFields({ idPrefix, checked }: { idPrefix: string; checked: 'records' | 'model' }) {
  const id = (name: string) => `${idPrefix}-${name}`;
  const modes = ['records', 'model'] as const;
  return (
    <fieldset className={s.modes} data-testid="ask-mode">
      <legend>How this chat works</legend>
      <div className={s.modeSwitch}>
        {modes.map(mode => (
          <label key={mode} className={s.mode} htmlFor={id(`mode-${mode}`)}>
            <input
              type="radio"
              id={id(`mode-${mode}`)}
              name="mode"
              value={mode}
              defaultChecked={mode === checked}
              aria-describedby={`${id(`mode-${mode}-line`)} ${id('mode-kept')}`}
              data-testid="ask-mode-choice"
              data-mode={mode}
            />
            <span data-code={mode} title={codeTitle(chatModeTerms, mode)}>
              {labelOf(chatModeTerms, mode)}
            </span>
          </label>
        ))}
      </div>
      <p className={s.modeWords}>
        {modes.map(mode => (
          <span key={mode} className={s.modeLine} id={id(`mode-${mode}-line`)} data-mode={mode}>
            {MODE_LINES[mode]}{' '}
          </span>
        ))}
        <span id={id('mode-kept')}>A chat keeps this choice.</span>
      </p>
    </fieldset>
  );
}
