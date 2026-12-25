'use client';

// ADR-0009 Amendment 1: the owner makes a link for one member to set a new password, with their own password entered
// again. A native form bound to a server action, so it works without JavaScript. The link is in the one answer and is
// shown this once; the page is not loaded again for it. The password field is emptied after every answer.
import { startTransition, useActionState, useEffect, useRef } from 'react';
import { CopyButton } from '@/components/CopyButton';
import { ProblemNotice } from '@/components/ProblemNotice';
import { formatTime } from '@/lib/format';
import { PASSWORD_MAX } from '@/lib/people';
import { createPasswordResetAction } from './actions';

export function PasswordResetFold({ actorId, name }: { actorId: string; name: string }) {
  const [state, action, pending] = useActionState(createPasswordResetAction, null);
  const field = useRef<HTMLInputElement>(null);
  const secret = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (state && secret.current) secret.current.value = '';
  }, [state]);
  const id = `reset-${actorId}`;
  return (
    <details data-testid="member-password-reset" open={state ? true : undefined}>
      <summary className="fold">Reset password…</summary>
      <p className="hint">
        Makes a link for {name} to set a new password. It works once, for one hour, and signs them out everywhere. Send it only to them; it will not
        be shown again.
      </p>
      {state && !state.ok ? <ProblemNotice problem={state.problem} title="No link was made." /> : null}
      {state?.ok ? (
        <div className="notice ok" role="status" data-testid="password-reset-link">
          <strong>Send this link to {name}. It will not be shown again.</strong>
          <p className="hint">It works once, until {formatTime(state.expiresAt)}. A newer link takes its place.</p>
          <div className="row">
            <input ref={field} readOnly aria-label={`Password reset link for ${name}`} className="mono" value={state.link} onFocus={e => e.currentTarget.select()} />
            <CopyButton text={state.link} field={field} testId="password-reset-copy" />
          </div>
        </div>
      ) : null}
      <form
        action={action}
        onSubmit={event => {
          event.preventDefault();
          if (pending) return;
          const data = new FormData(event.currentTarget);
          startTransition(() => action(data));
        }}
        className="stack"
        aria-label={`Reset the password of ${name}`}
        data-testid="password-reset-form"
        aria-busy={pending}
      >
        <input type="hidden" name="actorId" value={actorId} />
        <label htmlFor={id}>Your password</label>
        <input
          id={id} ref={secret} name="currentPassword" type="password" autoComplete="current-password" required maxLength={PASSWORD_MAX}
          aria-describedby={`${id}-hint`}
        />
        <p className="hint" id={`${id}-hint`}>Your own, not theirs. It is checked and not kept.</p>
        <div className="row actions">
          <button type="submit" className="secondary" disabled={pending} aria-disabled={pending}>{pending ? 'Working…' : 'Make a reset link'}</button>
        </div>
      </form>
    </details>
  );
}
