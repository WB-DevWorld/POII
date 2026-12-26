import type { Metadata } from 'next';
import type { ContextPackResponse, ProjectView, RecordDetail, ShareLinkView, SourceView } from '@poii/contracts';
import { Crumbs } from '@/components/Crumbs';
import { ProblemNotice } from '@/components/ProblemNotice';
import { apiTry, query, type Problem, type Result } from '@/lib/api';
import { formatTime } from '@/lib/format';
import { labelOf, shareKindTerms } from '@/lib/labels';
import { currentMe } from '@/lib/me';
import { isLinkFor, shareProblemMessage, shareTarget, type ShareTarget } from '@/lib/share-links';
import { LinkRows } from './LinkRows';
import { ShareForm } from './ShareForm';
import s from './sharing.module.css';

// Shared links (ADR-0016 slice 2), the owner's: a read-only link opens one item to anyone who has it, without an
// account. With an item in the address (`?kind=&target=` or `?kind=picture&project=`), the page makes links to it and
// lists them; without one, it lists every link, so the owner can see what is shared and turn any link off.

export const metadata: Metadata = { title: 'Shared links' };
export const dynamic = 'force-dynamic';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;
const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

/** What the page says about the item being shared. `refusal`: why it cannot be shared (no form is offered then). */
type Item = { title: string; href: string; neverSend: boolean; refusal: string | null };

async function loadItem(target: ShareTarget): Promise<Result<Item>> {
  const failed = (problem: Problem): Result<Item> => ({ ok: false, problem });
  switch (target.kind) {
    case 'conversation': {
      const source = await apiTry<SourceView>(`/v1/sources/${target.targetId}`);
      if (!source.ok) return failed(source.problem);
      return { ok: true, data: { title: source.data.title, href: `/sources/${target.targetId}/read`, neverSend: !source.data.aiAllowed, refusal: null } };
    }
    case 'story': {
      const record = await apiTry<RecordDetail>(`/v1/records/${target.targetId}`);
      if (!record.ok) return failed(record.problem);
      const refusal = record.data.reviewState === 'confirmed' ? null : shareProblemMessage('not_confirmed');
      return { ok: true, data: { title: record.data.title, href: `/records/${target.targetId}`, neverSend: !record.data.aiAllowed, refusal } };
    }
    case 'picture': {
      if (!target.projectId) return { ok: true, data: { title: 'The current picture, every project', href: '/picture', neverSend: false, refusal: null } };
      // The picture's areas are the projects in use; an archived one can still be named by an older link.
      const [active, archived] = await Promise.all([apiTry<ProjectView[]>('/v1/projects'), apiTry<ProjectView[]>('/v1/projects?archived=true')]);
      if (!active.ok) return failed(active.problem);
      const project = [...active.data, ...(archived.ok ? archived.data : [])].find(p => p.id === target.projectId);
      if (!project) return failed({ code: 'not_found', message: 'That project is not in POII any more.' });
      return {
        ok: true,
        data: { title: `The current picture of ${project.name}`, href: `/picture?area=${project.id}`, neverSend: project.neverSendDefault, refusal: null },
      };
    }
    case 'context_pack': {
      const run = await apiTry<unknown>(`/v1/exports/${target.targetId}`);
      if (!run.ok) return failed(run.problem);
      const pack = run.data as Partial<ContextPackResponse> | null;
      if (!pack || typeof pack !== 'object' || !pack.manifest || typeof pack.markdown !== 'string') {
        return { ok: true, data: { title: 'An export', href: '/export', neverSend: false, refusal: shareProblemMessage('not_a_context_pack') } };
      }
      return {
        ok: true,
        data: {
          title: `Context pack made ${formatTime(pack.manifest.generatedAt)} (${pack.manifest.recordCount} records)`,
          href: `/export?run=${target.targetId}`,
          neverSend: false,
          refusal: null,
        },
      };
    }
  }
}

function NotAllowed() {
  return (
    <section>
      <h1>Shared links</h1>
      <p className="notice" role="status" data-testid="sharing-not-allowed">
        Only the owner shares items by link. Ask them if something should be shared with someone outside POII.
      </p>
    </section>
  );
}

const ABOUT = (
  <p className="lede" data-testid="page-purpose">
    A shared link lets someone read one item without an account: a conversation with its confirmed marks, the story of a
    record, the current picture, or a context pack. It works until it expires or you turn it off, and it never lets anyone
    change anything. It leaves out what is never sent outside POII unless you choose otherwise.
  </p>
);

export default async function SharingPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const kind = first(sp.kind);
  const target = kind ? shareTarget(kind, first(sp.target), first(sp.project)) : null;
  // Who is asking and the links, at once (owner's page budget: two rounds). The API refuses the links to someone who
  // may not share, so reading them before the answer on who is asking shows nothing more.
  const [me, listed, chosen] = await Promise.all([
    currentMe(),
    kind && !target ? null : apiTry<ShareLinkView[]>(
      target ? `/v1/share-links${query({ kind: target.kind, targetId: target.kind === 'picture' ? undefined : target.targetId })}` : '/v1/share-links',
    ),
    target ? loadItem(target) : null,
  ]);
  if (me && !me.allowed?.includes('share')) return <NotAllowed />;

  if (kind && !target) {
    return (
      <section>
        <Crumbs trail={[{ href: '/sharing', label: 'Shared links' }]} />
        <h1>Share</h1>
        <p className="notice warn" role="status" data-testid="sharing-unknown-item">
          This address does not name something to share. Open the item in POII and choose Share there.
        </p>
      </section>
    );
  }

  if (!target) {
    const links = listed!;
    if (!links.ok && links.problem.code === 'role_not_allowed') return <NotAllowed />;
    const open = links.ok ? links.data.filter(l => l.state === 'active') : [];
    const closed = links.ok ? links.data.filter(l => l.state !== 'active') : [];
    return (
      <section>
        <h1>Shared links</h1>
        {ABOUT}
        <p className="hint">To share something, open it and choose Share: a conversation, a record, the current picture or a context pack on the Export page.</p>
        {!links.ok ? (
          <ProblemNotice problem={links.problem} title="The links could not be loaded." />
        ) : (
          <>
            <div className="card" data-testid="share-links-open">
              <h2 id="links-open">Links that open</h2>
              {open.length ? <LinkRows links={open} labelledBy="links-open" item /> : <p className="hint">None. Nothing is shared by link now.</p>}
            </div>
            {closed.length ? (
              <details className={`card ${s.closed}`} data-testid="share-links-closed">
                <summary id="links-closed" className="fold">Links that no longer open ({closed.length})</summary>
                <LinkRows links={closed} labelledBy="links-closed" item />
              </details>
            ) : null}
          </>
        )}
      </section>
    );
  }

  const item = chosen!;
  const links = listed!;
  if (!links.ok && links.problem.code === 'role_not_allowed') return <NotAllowed />;
  const mine = links.ok ? links.data.filter(l => isLinkFor(l, target)) : [];
  const openIds = links.ok ? mine.filter(l => l.state === 'active').map(l => l.id) : null;
  const kindLabel = labelOf(shareKindTerms, target.kind);
  return (
    <section>
      <Crumbs trail={[{ href: '/sharing', label: 'Shared links' }]} />
      <h1 data-testid="sharing-title">Share: {item.ok ? item.data.title : kindLabel}</h1>
      {ABOUT}
      {!item.ok ? (
        <ProblemNotice problem={item.problem} title="What you want to share could not be loaded." />
      ) : (
        <>
          <p className={`row ${s.item}`}>
            <span className="tag kind" data-code={target.kind}>{kindLabel}</span>{' '}
            <a className="link" href={item.data.href} data-testid="sharing-item">Open it in POII</a>
          </p>
          {item.data.neverSend && !item.data.refusal ? (
            <p className="notice warn" role="status" data-testid="sharing-never-send">
              {target.kind === 'picture'
                ? 'This project is marked never send. A link leaves out the decisions and questions that come from never-send material, unless you include it.'
                : 'This is marked never send. A link to it can only be made by including never-send material.'}
            </p>
          ) : null}
          {item.data.refusal ? (
            <p className="notice warn" role="status" data-testid="sharing-refused">{item.data.refusal}</p>
          ) : (
            <ShareForm target={target} openIds={openIds} mayIncludeNeverSend={me?.allowed?.includes('delete') ?? false} />
          )}
        </>
      )}
      <div className="card" data-testid="share-links-item">
        <h2 id="links-item">Links to this</h2>
        {!links.ok ? (
          <ProblemNotice problem={links.problem} title="The links could not be loaded." />
        ) : mine.length ? (
          <LinkRows links={mine} labelledBy="links-item" item={false} />
        ) : (
          <p className="hint">{item.ok && !item.data.refusal ? 'None yet. Make the first one above.' : 'None yet.'}</p>
        )}
      </div>
      {target.kind === 'picture' ? <p className="hint">The picture is worked out each time the link is opened, so it always shows what is decided then.</p> : null}
      <p className="hint">Every link, to anything, is listed on <a href="/sharing">Shared links</a>.</p>
    </section>
  );
}
