'use client';

import { type RefObject, useActionState, useEffect, useRef, useState } from 'react';
import { ProblemNotice } from '@/components/ProblemNotice';
import { formatTime } from '@/lib/format';
import { labelOf, memberRoleTerms } from '@/lib/labels';
import { createInvitationAction } from './actions';

/** Copies the link. Drawn only once scripts run: without them there is nothing to copy with, and the field is there. */
function CopyButton({ text, field }: { text: string; field: RefObject<HTMLInputElement | null> }) {
  const [ready, setReady] = useState(false);
  const [copied, setCopied] = useState(false);
  useEffect(() => setReady(true), []);
  if (!ready) return null;
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      // No clipboard here (an insecure page, or the browser said no): select the link, so a copy shortcut takes it.
      field.current?.select();
    }
  }
  return (
    <button type="button" className="secondary" onClick={copy} data-testid="invitation-copy">
      {copied ? 'Copied' : 'Copy the link'}
    </button>
  );
}

/**
 * Makes an invitation link and shows it this once; it is never stored or shown again (ADR-0016). `openIds` are the
 * links not used yet, as the page last loaded them: once the link shown here is withdrawn it leaves that list, and
 * the link goes too. Null when the list could not be loaded: the link stays, rather than vanish unseen.
 */
export function InviteForm({ openIds }: { openIds: string[] | null }) {
  const [state, action, pending] = useActionState(createInvitationAction, null);
  const field = useRef<HTMLInputElement>(null);
  const shown = state?.ok && (openIds === null || openIds.includes(state.id)) ? state : null;
  return (
    <div className="card" data-testid="invite">
      <h2>Invite someone</h2>
      {state && !state.ok ? <ProblemNotice problem={state.problem} /> : null}
      {shown ? (
        <div className="notice ok" role="status" data-testid="invitation-link">
          <strong>Send this link to the person you are inviting. It will not be shown again.</strong>
          <p className="hint">
            It lets one person join as {labelOf(memberRoleTerms, shown.role).toLowerCase()}, once, until {formatTime(shown.expiresAt)}. Anyone who has
            the link can use it, so send it only to them.
          </p>
          <div className="row">
            <input ref={field} readOnly aria-label="Invitation link" className="mono" value={shown.link} onFocus={e => e.currentTarget.select()} />
            <CopyButton text={shown.link} field={field} />
          </div>
        </div>
      ) : null}
      <form action={action} aria-label="Invite someone" data-testid="invite-form" aria-busy={pending}>
        <fieldset>
          <legend>They may</legend>
          <label className="check">
            <input type="radio" name="role" value="viewer" defaultChecked /> <strong>{memberRoleTerms.viewer.label}:</strong> {memberRoleTerms.viewer.meaning}
          </label>
          <label className="check">
            <input type="radio" name="role" value="approver" /> <strong>{memberRoleTerms.approver.label}:</strong> {memberRoleTerms.approver.meaning}
          </label>
        </fieldset>
        <p className="hint">
          You get a link to send them. It works once, for 7 days. They choose their own login and password when they open it.
        </p>
        <div className="row actions">
          <button type="submit" disabled={pending} aria-disabled={pending}>{pending ? 'Working…' : 'Make an invitation link'}</button>
        </div>
      </form>
    </div>
  );
}
