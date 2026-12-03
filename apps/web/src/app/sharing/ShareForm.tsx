'use client';

import { useActionState, useRef } from 'react';
import { CopyButton } from '@/components/CopyButton';
import { ProblemNotice } from '@/components/ProblemNotice';
import { formatTime } from '@/lib/format';
import { labelOf, shareKindTerms } from '@/lib/labels';
import { DEFAULT_EXPIRY_DAYS, EXPIRY_CHOICES, expiryWords, type ShareTarget } from '@/lib/share-links';
import { createShareLinkAction } from './actions';

/**
 * Makes a share link for one item and shows it this once; it is never stored or shown again (ADR-0016 slice 2).
 * `openIds` are this item's links that still open, as the page last loaded them: once the link shown here is turned
 * off it leaves that list, and the link goes too. Null when the list could not be loaded: the link stays, rather than
 * vanish unseen. `mayIncludeNeverSend`: the person may also share never-send material (`delete`, the owner).
 */
export function ShareForm({ target, openIds, mayIncludeNeverSend }: { target: ShareTarget; openIds: string[] | null; mayIncludeNeverSend: boolean }) {
  const [state, action, pending] = useActionState(createShareLinkAction, null);
  const field = useRef<HTMLInputElement>(null);
  const shown = state?.ok && (openIds === null || openIds.includes(state.id)) ? state : null;
  return (
    <div className="card" data-testid="share">
      <h2>Make a link</h2>
      {state && !state.ok ? <ProblemNotice problem={state.problem} /> : null}
      {shown ? (
        <div className="notice ok" role="status" data-testid="share-link">
          <strong>Send this link to the people who should read this. It will not be shown again.</strong>
          <p className="hint">
            Anyone who has it can read this {labelOf(shareKindTerms, shown.kind).toLowerCase()} without signing in, until {formatTime(shown.expiresAt)} or
            until you turn it off.{shown.includeNeverSend ? ' It includes never-send material.' : ''}
          </p>
          <div className="row">
            <input ref={field} readOnly aria-label="Share link" className="mono" value={shown.link} onFocus={e => e.currentTarget.select()} />
            <CopyButton text={shown.link} field={field} testId="share-copy" />
          </div>
        </div>
      ) : null}
      <form action={action} aria-label="Make a share link" data-testid="share-form" aria-busy={pending}>
        <input type="hidden" name="kind" value={target.kind} />
        {target.kind === 'picture' ? (
          <input type="hidden" name="projectId" value={target.projectId ?? ''} />
        ) : (
          <input type="hidden" name="targetId" value={target.targetId} />
        )}
        <label htmlFor="share-days">The link works for</label>
        <select id="share-days" name="days" defaultValue={String(DEFAULT_EXPIRY_DAYS)}>
          {EXPIRY_CHOICES.map(days => (
            <option key={days} value={days}>{expiryWords(days)}</option>
          ))}
        </select>
        {mayIncludeNeverSend ? (
          <>
            <label className="check">
              <input type="checkbox" name="includeNeverSend" value="yes" aria-describedby="share-never-send-hint" data-testid="share-include-never-send" /> Include
              never-send material
            </label>
            <p className="notice warn" id="share-never-send-hint">
              Without this, the link leaves out every source marked never send, and every record that comes from one. With it, whoever has the link reads
              them too. Choose it only when the people you send it to may see everything.
            </p>
          </>
        ) : null}
        <div className="row actions">
          <button type="submit" disabled={pending} aria-disabled={pending}>{pending ? 'Working…' : 'Make a link'}</button>
        </div>
      </form>
    </div>
  );
}
