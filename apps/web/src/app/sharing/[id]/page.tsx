import type { Metadata } from 'next';
import type { ShareLinkView, ShareViewEntry } from '@poii/contracts';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { CodeTag } from '@/components/Badges';
import { Crumbs } from '@/components/Crumbs';
import { ProblemNotice } from '@/components/ProblemNotice';
import r from '@/components/SettingsRows.module.css';
import { apiTry } from '@/lib/api';
import { formatTime } from '@/lib/format';
import { shareKindTerms, shareLinkStateTerms, shareViewerClientTerms } from '@/lib/labels';
import { currentMe } from '@/lib/me';
import { itemHref, linkName, sharingHref, type ShareTarget } from '@/lib/share-links';
import { revokeShareLinkAction } from '../actions';
import s from '../sharing.module.css';

// One share link (ADR-0016 slice 2), for the owner: what it shows, until when, and each time it was opened. POII keeps
// only when and a coarse kind of client for each view, never who opened it, their address or their browser.

export const metadata: Metadata = { title: 'Shared link' };
export const dynamic = 'force-dynamic';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VIEWS_SHOWN = 500;

export default async function SharedLinkPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const me = await currentMe();
  const notFound = (
    <section>
      <Crumbs trail={[{ href: '/sharing', label: 'Shared links' }]} />
      <h1>Shared link</h1>
      <p className="notice warn" role="status" data-testid="share-link-unknown">There is no such link. Every link is listed on Shared links.</p>
    </section>
  );
  if (me && !me.allowed?.includes('share')) {
    return (
      <section>
        <h1>Shared link</h1>
        <p className="notice" role="status" data-testid="sharing-not-allowed">Only the owner shares items by link.</p>
      </section>
    );
  }
  if (!ID.test(id)) return notFound;
  const [links, views] = await Promise.all([
    apiTry<ShareLinkView[]>('/v1/share-links'),
    apiTry<ShareViewEntry[]>(`/v1/share-links/${id}/views?limit=${VIEWS_SHOWN}`),
  ]);
  if (!links.ok) {
    return (
      <section>
        <Crumbs trail={[{ href: '/sharing', label: 'Shared links' }]} />
        <h1>Shared link</h1>
        <ProblemNotice problem={links.problem} title="The link could not be loaded." />
      </section>
    );
  }
  const link = links.data.find(l => l.id === id.toLowerCase());
  if (!link) return notFound;
  const target: ShareTarget = link.kind === 'picture' ? { kind: 'picture', projectId: link.projectId } : { kind: link.kind, targetId: link.targetId ?? '' };
  return (
    <section>
      <Crumbs trail={[{ href: '/sharing', label: 'Shared links' }]} />
      <h1 data-testid="share-link-title">Shared link: {linkName(link)}</h1>
      <p className="lede" data-testid="page-purpose">
        What this link shows, whether it still opens, and each time it was opened.
      </p>
      {/* What the link is, in one card: what kind of item, whether it opens, its dates, and turning it off. */}
      <div className="card">
        <p className="row tags">
          <CodeTag terms={shareKindTerms} code={link.kind} testId="share-link-kind" />
          <CodeTag terms={shareLinkStateTerms} code={link.state} tone={link.state === 'active' ? 'ok' : undefined} testId="share-link-state" />
          {link.targetGone ? (
            <span className="tag" data-testid="share-link-gone" title="The item was deleted, so the link no longer opens.">no longer in POII</span>
          ) : null}
          {link.includeNeverSend ? (
            <span className="tag danger" data-code="include_never_send" title="This link also shows never-send material (includeNeverSend: true)">
              includes never-send
            </span>
          ) : null}
        </p>
        <dl className={`meta ${s.facts}`}>
          <div>
            <dt>Shows</dt>
            <dd>
              {link.targetGone ? (
                <span data-testid="share-link-item">Nothing: it was deleted from POII</span>
              ) : (
                <a href={itemHref(link)} data-testid="share-link-item">Open it in POII</a>
              )}
            </dd>
          </div>
          <div>
            <dt>Made</dt>
            <dd>{formatTime(link.createdAt)}</dd>
          </div>
          <div>
            <dt>{link.state === 'revoked' ? 'Turned off' : link.state === 'expired' ? 'Expired' : 'Works until'}</dt>
            <dd>{formatTime(link.state === 'revoked' ? link.revokedAt : link.expiresAt)}</dd>
          </div>
          <div>
            <dt>Opened</dt>
            <dd data-testid="share-link-count">{link.viewCount === 1 ? 'once' : `${link.viewCount} times`}</dd>
          </div>
        </dl>
        {link.targetGone ? (
          <p className="notice" role="status" data-testid="share-link-gone-note">
            The item was deleted from POII, so this link no longer opens, and no new link can be made to it.
          </p>
        ) : null}
        {link.state === 'active' ? (
          <ActionForm action={revokeShareLinkAction} aria-label="Turn this link off" testId="share-link-revoke" className={s.off}>
            <input type="hidden" name="linkId" value={link.id} />
            <p className="hint">Turning it off stops it at once, for everyone who has it. It cannot be turned on again; make a new link instead.</p>
            <SubmitButton className="secondary">Turn off</SubmitButton>
          </ActionForm>
        ) : link.targetGone ? null : (
          <p className="hint">
            This link no longer opens. <a href={sharingHref(target)}>Make a new link</a> to share it again.
          </p>
        )}
      </div>
      <div className="card">
        <h2 id="views-title">When it was opened</h2>
        <p className="hint">POII notes only when, and roughly what opened it. It never keeps who it was, their address or their browser.</p>
        {!views.ok ? (
          <ProblemNotice problem={views.problem} title="The views could not be loaded." />
        ) : views.data.length === 0 ? (
          <p className="hint" data-testid="share-views-none">Nobody has opened it yet.</p>
        ) : (
          // Rows, not a table (owner decision 16): when, and what kind of browser opened it.
          <>
            <ul className={r.rows} aria-labelledby="views-title" data-testid="share-view-list">
              {views.data.map((view, i) => (
                <li key={`${view.viewedAt}-${i}`} className={r.row}>
                  <div className={r.head}>
                    <p className={`${r.text} ${r.title}`}>{formatTime(view.viewedAt)}</p>
                    <div className={r.tags}>
                      <CodeTag terms={shareViewerClientTerms} code={view.client} testId="share-view-client" />
                    </div>
                  </div>
                </li>
              ))}
            </ul>
            {views.data.length === VIEWS_SHOWN ? <p className="hint">The newest {VIEWS_SHOWN} are shown.</p> : null}
          </>
        )}
      </div>
      {/* ADR-0023 §6, ADR-0014 §1: the link's id and codes, closed until opened. Never the link itself: POII does not keep it. */}
      <details className={s.technical} data-testid="technical-details">
        <summary className="fold">Technical details (ids and codes used by the API and agents)</summary>
        <dl className="pairs mono">
          <dt>id</dt>
          <dd>{link.id}</dd>
          <dt>kind</dt>
          <dd>{link.kind}</dd>
          <dt>state</dt>
          <dd>{link.state}</dd>
          <dt>targetId</dt>
          <dd>{link.targetId ?? 'null'}</dd>
          <dt>projectId</dt>
          <dd>{link.projectId ?? 'null'}</dd>
          <dt>targetGone</dt>
          <dd>{String(link.targetGone)}</dd>
          <dt>includeNeverSend</dt>
          <dd>{String(link.includeNeverSend)}</dd>
        </dl>
        <p className="hint">
          What each code means is in the <a href="/glossary">glossary</a>.
        </p>
      </details>
    </section>
  );
}
