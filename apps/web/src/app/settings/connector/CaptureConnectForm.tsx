'use client';

import { startTransition, useActionState, useEffect, useRef, type FormEvent } from 'react';
import { CopyButton } from '@/components/CopyButton';
import { ProblemNotice } from '@/components/ProblemNotice';
import { formatDay } from '@/lib/format';
import { DEFAULT_TOKEN_DAYS, ENV_FILE, envFileText, HOOK_PATH_PLACEHOLDER, hookSettingsText, optInFileText, TOKEN_DAYS } from '@/lib/connector-capture';
import { captureAiChoiceTerms } from '@/lib/labels';
import { connectClaudeCodeAction } from './capture-actions';
import styles from './CaptureSection.module.css';

/**
 * "Connect Claude Code" (ADR-0026 §5): makes a capture token and shows it this once, inside the text to paste into
 * Claude Code: the env file with the address and the token, the opt-in file `.poii/capture.json` (hook version 2) and
 * the hook's three events. The token is never stored or shown again. `liveIds`: the hook connections that have not
 * stopped, as the page last loaded them; once the one shown here stops, what was shown goes too. Null when the list
 * could not be loaded: what was shown stays, rather than vanish unseen. `apiUrl`: the address the hook sends to.
 *
 * With JavaScript the form is sent in a transition, so a refusal keeps what was chosen; without it the form posts to
 * the same server action and the page comes back with the answer, and a refusal puts the choices back.
 */
export function CaptureConnectForm({ apiUrl, liveIds }: { apiUrl: string; liveIds: string[] | null }) {
  const [state, action, pending] = useActionState(connectClaudeCodeAction, null);
  const form = useRef<HTMLFormElement>(null);
  const tokenField = useRef<HTMLInputElement>(null);
  const envField = useRef<HTMLTextAreaElement>(null);
  const optInField = useRef<HTMLTextAreaElement>(null);
  const hookField = useRef<HTMLTextAreaElement>(null);
  const shown = state?.ok && (liveIds === null || liveIds.includes(state.connectionId)) ? state : null;
  const values = state && !state.ok ? state.values : null;

  // Connected: the form is emptied for the next one.
  useEffect(() => {
    if (state?.ok) form.current?.reset();
  }, [state]);

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    const data = new FormData(event.currentTarget);
    startTransition(() => action(data));
  };

  const env = shown ? envFileText(apiUrl, shown.secret) : '';
  const optIn = optInFileText();
  const hook = hookSettingsText();
  return (
    <div data-testid="capture-connect-claude_code">
      {state && !state.ok ? <ProblemNotice problem={state.problem} title="Claude Code was not connected." /> : null}
      {shown ? (
        <div className="notice ok" role="status" data-testid="capture-connected">
          <strong>Claude Code is connected. Copy its capture token now: it will not be shown again.</strong>
          <p className="hint">
            The token can only add messages to the chats of this connection: it reads nothing and can do nothing else in POII.
            {shown.expiresAt ? ` It expires on ${formatDay(shown.expiresAt)}.` : ''} Treat it like a password. If it is lost, stop saving for
            this connection below and connect Claude Code again.
          </p>
          <label htmlFor="capture-token">Capture token</label>
          <div className="row">
            <input ref={tokenField} id="capture-token" readOnly className="mono" value={shown.secret} spellCheck={false} autoComplete="off" />
            <CopyButton text={shown.secret} field={tokenField} testId="capture-token-copy" label="Copy the token" />
          </div>
          <ol className={styles.steps}>
            <li>
              <label htmlFor="capture-env">
                The address and the token, for the file <span className="mono">{ENV_FILE}</span> in your project
              </label>
              <textarea ref={envField} id="capture-env" className={`short ${styles.snippet}`} readOnly rows={3} wrap="off" spellCheck={false} value={env} />
              <CopyButton text={env} field={envField} testId="capture-env-copy" label="Copy the two lines" />
              <p className="hint">
                Keep this file out of git: add <span className="mono">{ENV_FILE}</span> to <span className="mono">.git/info/exclude</span>.
                The hook will not use it while git tracks it. Or put both settings in your environment instead.
              </p>
            </li>
            <li>
              <label htmlFor="capture-opt-in">
                Saving switched on for the project: the file <span className="mono">.poii/capture.json</span>
              </label>
              <textarea ref={optInField} id="capture-opt-in" className={styles.snippet} readOnly rows={9} wrap="off" spellCheck={false} value={optIn} />
              <CopyButton text={optIn} field={optInField} testId="capture-opt-in-copy" label="Copy the opt-in file" />
              <p className="hint">
                Commit it only if everyone working in the repository agrees that their Claude Code sessions in it may be saved.
                Add <span className="mono">&quot;aiAllowed&quot;: false</span> to keep this project’s chats away from AI whatever this connection
                allows.
              </p>
            </li>
            <li>
              <label htmlFor="capture-hook">
                The hook, for <span className="mono">.claude/settings.local.json</span> in your project (or your own <span className="mono">~/.claude/settings.json</span>)
              </label>
              <textarea ref={hookField} id="capture-hook" className={styles.snippet} readOnly rows={21} wrap="off" spellCheck={false} value={hook} />
              <CopyButton text={hook} field={hookField} testId="capture-hook-copy" label="Copy the hook settings" />
              <p className="hint">
                Replace <span className="mono">{HOOK_PATH_PLACEHOLDER}</span> with where POII’s <span className="mono">scripts/poii-hook.mjs</span> is
                on your computer; on Windows, with forward slashes. Claude Code runs the hook once you trust the project folder.
              </p>
            </li>
          </ol>
          <p className="hint">The address works once the server routes POII’s capture path, as the owner’s checklist sets it up.</p>
        </div>
      ) : null}
      <form ref={form} action={action} onSubmit={onSubmit} aria-label="Connect Claude Code" data-testid="capture-connect-form" aria-busy={pending}>
        <fieldset>
          <legend>Chats from Claude Code and AI</legend>
          {(['false', 'true'] as const).map(code => (
            <label className="check" key={`${code}-${values?.aiAllowed ?? ''}`}>
              <input type="radio" name="aiAllowed" value={code} required defaultChecked={values?.aiAllowed === code} data-code={code} />{' '}
              <span>{captureAiChoiceTerms[code].label}</span>
            </label>
          ))}
          <p className="hint">
            Choose one; nothing is chosen for you. A project’s opt-in file can only keep its chats away from AI, never allow them.
            Keeping a chat away from AI stops POII from sending it on; it does not take anything back from Claude Code.
          </p>
        </fieldset>
        <label htmlFor="capture-days">The capture token expires after</label>
        <select id="capture-days" name="days" defaultValue={values?.days || String(DEFAULT_TOKEN_DAYS)} key={`days-${values?.days ?? ''}`}>
          {TOKEN_DAYS.map(days => (
            <option key={days} value={days}>{days} days</option>
          ))}
        </select>
        <p className="hint">Everyone who can read this workspace can read the chats it saves, like any source.</p>
        <div className="row actions">
          <button type="submit" disabled={pending} aria-disabled={pending}>{pending ? 'Working…' : 'Connect Claude Code'}</button>
        </div>
      </form>
    </div>
  );
}
