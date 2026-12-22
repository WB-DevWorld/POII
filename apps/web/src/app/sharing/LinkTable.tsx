import type { ShareLinkView } from '@poii/contracts';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { CodeTag } from '@/components/Badges';
import { formatTime } from '@/lib/format';
import { shareKindTerms, shareLinkStateTerms } from '@/lib/labels';
import { itemHref, linkName } from '@/lib/share-links';
import { revokeShareLinkAction } from './actions';
import s from './LinkTable.module.css';

/**
 * Share links as the owner sees them: what each shows, whether it still opens, until when, and how often it was
 * opened. Never the link itself, which POII does not keep. `item`: also name the item, as it is called now, and lead
 * to it (the list of every link); on one item's page that is already the heading. An item that was deleted is named
 * by its kind only, and said to be gone: its links no longer open.
 *
 * ADR-0023 §6: a row leads with the item's name, or with when the link was made where the page already names the
 * item; whether it still opens comes after, as a tag.
 */
export function LinkTable({ links, labelledBy, item }: { links: ShareLinkView[]; labelledBy: string; item: boolean }) {
  return (
    <div className="table-wrap" role="region" aria-labelledby={labelledBy} tabIndex={0}>
      <table data-testid="share-link-list">
        <thead>
          <tr>
            {item ? <th>Shows</th> : null}
            <th>Made</th>
            <th>Link</th>
            <th>Works until</th>
            <th>Opened</th>
            <th><span className="visually-hidden">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {links.map(link => (
            <tr key={link.id} data-share-link-id={link.id} data-state={link.state} data-target-gone={link.targetGone || undefined}>
              {item ? (
                <td>
                  {link.targetGone ? (
                    <span data-code={link.kind} data-testid="share-link-name">{linkName(link)}</span>
                  ) : (
                    <a href={itemHref(link)} data-code={link.kind} data-testid="share-link-name">{linkName(link)}</a>
                  )}
                  {/* A title alone does not say whether the conversation or a record's story is shared. */}
                  {link.kind === 'conversation' || link.kind === 'story' ? <span className="hint"> · {shareKindTerms[link.kind].label}</span> : null}
                  {link.targetGone ? (
                    <>
                      {' '}
                      <span className="tag" data-testid="share-link-gone" title="The item was deleted, so the link no longer opens.">no longer in POII</span>
                    </>
                  ) : null}
                </td>
              ) : null}
              <td className="nowrap">{formatTime(link.createdAt)}</td>
              <td>
                <CodeTag terms={shareLinkStateTerms} code={link.state} tone={link.state === 'active' ? 'ok' : undefined} testId="share-link-state" />
                {link.includeNeverSend ? (
                  <>
                    {' '}
                    <span className="tag danger" data-code="include_never_send" title="This link also shows never-send material (includeNeverSend: true)">
                      includes never-send
                    </span>
                  </>
                ) : null}
              </td>
              <td className="nowrap">{link.state === 'revoked' ? `turned off ${formatTime(link.revokedAt)}` : formatTime(link.expiresAt)}</td>
              <td>
                <a className={s.views} href={`/sharing/${link.id}`} data-testid="share-link-views">
                  {link.viewCount === 1 ? 'once' : `${link.viewCount} times`}
                </a>
                {link.lastViewedAt ? <span className="hint"> · last {formatTime(link.lastViewedAt)}</span> : null}
              </td>
              {/* "Turn off" stays on one line in its pill. */}
              <td className="nowrap">
                {link.state === 'active' ? (
                  <ActionForm action={revokeShareLinkAction} aria-label="Turn this link off" testId="share-link-revoke">
                    <input type="hidden" name="linkId" value={link.id} />
                    <SubmitButton className="secondary">Turn off</SubmitButton>
                  </ActionForm>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
