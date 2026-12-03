import type { ShareLinkView } from '@poii/contracts';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { CodeTag } from '@/components/Badges';
import { formatTime } from '@/lib/format';
import { shareKindTerms, shareLinkStateTerms } from '@/lib/labels';
import { itemHref } from '@/lib/share-links';
import { revokeShareLinkAction } from './actions';

/**
 * Share links as the owner sees them: what each shows, whether it still opens, until when, and how often it was
 * opened. Never the link itself, which POII does not keep. `item`: also name the item and lead to it (the list of
 * every link); on one item's page that is already the heading.
 */
export function LinkTable({ links, labelledBy, item }: { links: ShareLinkView[]; labelledBy: string; item: boolean }) {
  return (
    <div className="table-wrap" role="region" aria-labelledby={labelledBy} tabIndex={0}>
      <table data-testid="share-link-list">
        <thead>
          <tr>
            {item ? <th>Shows</th> : null}
            <th>Link</th>
            <th>Made</th>
            <th>Works until</th>
            <th>Opened</th>
            <th><span className="visually-hidden">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {links.map(link => (
            <tr key={link.id} data-share-link-id={link.id} data-state={link.state}>
              {item ? (
                <td>
                  <a href={itemHref(link)} data-code={link.kind}>{shareKindTerms[link.kind].label}</a>
                  {link.kind === 'picture' && !link.projectId ? <span className="hint"> (every project)</span> : null}
                </td>
              ) : null}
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
              <td className="nowrap">{formatTime(link.createdAt)}</td>
              <td className="nowrap">{link.state === 'revoked' ? `turned off ${formatTime(link.revokedAt)}` : formatTime(link.expiresAt)}</td>
              <td>
                <a href={`/sharing/${link.id}`} data-testid="share-link-views">
                  {link.viewCount === 1 ? 'once' : `${link.viewCount} times`}
                </a>
                {link.lastViewedAt ? <span className="hint"> · last {formatTime(link.lastViewedAt)}</span> : null}
              </td>
              <td>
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
