import type { ShareLinkView } from '@poii/contracts';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { CodeTag } from '@/components/Badges';
import { Icon } from '@/components/Icon';
import r from '@/components/SettingsRows.module.css';
import { formatTime } from '@/lib/format';
import { shareKindTerms, shareLinkStateTerms } from '@/lib/labels';
import { itemHref, linkName } from '@/lib/share-links';
import { revokeShareLinkAction } from './actions';
import s from './LinkRows.module.css';

/**
 * Share links as the owner sees them: what each shows, whether it still opens, until when, and how often it was
 * opened. Never the link itself, which POII does not keep. `item`: also name the item, as it is called now, and lead
 * to it (the list of every link); on one item's page that is already the heading. An item that was deleted is named
 * by its kind only, and said to be gone: its links no longer open.
 *
 * ADR-0023 §6: a row leads with the item's name, or with when the link was made where the page already names the
 * item; whether it still opens comes after, as a tag. Rows, not a table (owner decision 16): one column at every
 * width, so a phone never scrolls sideways, and "Opened … times" and "Turn off" sit under the words as 44 px targets.
 */
export function LinkRows({ links, labelledBy, item }: { links: ShareLinkView[]; labelledBy: string; item: boolean }) {
  return (
    <ul className={r.rows} aria-labelledby={labelledBy} data-testid="share-link-list">
      {links.map(link => {
        const made = <span data-testid="share-link-made">{formatTime(link.createdAt)}</span>;
        return (
          <li key={link.id} className={`${r.row} ${s.row}`} data-share-link-id={link.id} data-state={link.state} data-target-gone={link.targetGone || undefined}>
            <div className={`${r.head} ${s.head}`}>
              <span className={r.tile}><Icon name="share" /></span>
              <div className={r.text}>
                {item ? (
                  <p className={r.title}>
                    {link.targetGone ? (
                      <span data-code={link.kind} data-testid="share-link-name">{linkName(link)}</span>
                    ) : (
                      <a href={itemHref(link)} data-code={link.kind} data-testid="share-link-name">{linkName(link)}</a>
                    )}
                    {/* A title alone does not say whether the conversation or a record's story is shared. */}
                    {link.kind === 'conversation' || link.kind === 'story' ? <span className="hint"> · {shareKindTerms[link.kind].label}</span> : null}
                  </p>
                ) : (
                  <p className={r.title}>Link made {made}</p>
                )}
                <p className={r.meta}>
                  {item ? <>made {made} · </> : null}
                  {link.state === 'revoked' ? `turned off ${formatTime(link.revokedAt)}` : `works until ${formatTime(link.expiresAt)}`}
                </p>
              </div>
              <p className={`${r.tags} ${s.tags}`}>
                <CodeTag terms={shareLinkStateTerms} code={link.state} tone={link.state === 'active' ? 'ok' : undefined} testId="share-link-state" />
                {link.includeNeverSend ? (
                  <span className="tag danger" data-code="include_never_send" title="This link also shows never-send material (includeNeverSend: true)">
                    includes never-send
                  </span>
                ) : null}
                {item && link.targetGone ? (
                  <span className="tag" data-testid="share-link-gone" title="The item was deleted, so the link no longer opens.">no longer in POII</span>
                ) : null}
              </p>
            </div>
            <div className={s.more}>
              <p className={r.actions}>
                <a href={`/sharing/${link.id}`} data-testid="share-link-views">
                  Opened {link.viewCount === 1 ? 'once' : `${link.viewCount} times`}
                </a>
                {link.lastViewedAt ? <span className="hint">last {formatTime(link.lastViewedAt)}</span> : null}
              </p>
              {link.state === 'active' ? (
                <ActionForm action={revokeShareLinkAction} aria-label="Turn this link off" testId="share-link-revoke">
                  <input type="hidden" name="linkId" value={link.id} />
                  <SubmitButton className="secondary">Turn off</SubmitButton>
                </ActionForm>
              ) : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
