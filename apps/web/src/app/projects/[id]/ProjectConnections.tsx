import type { ActorView, BrowseResponse, ImportBatchView, LinkView, ProjectPageResponse } from '@poii/contracts';
import { Icon, type IconName } from '@/components/Icon';
import { ProblemNotice } from '@/components/ProblemNotice';
import { apiTry, query, type Result } from '@/lib/api';
import { formatDay } from '@/lib/format';
import { codeTitle, labelOf, linkKindTerms, linkMadeByTerms } from '@/lib/labels';
import { sourceLinksHref } from '@/lib/links';
import { LINKS_READ, ORIGINS_READ, projectLinks, projectOrigins, type OriginWay, type ProjectLink } from '@/lib/project-connections';
import s from './project.module.css';

// A project's Connections section, in two parts (the owner's decision of 2026-12-15). "Where it comes from": each
// way its chats and files reached POII, with what that way saves (the prototype's rows: an export, a connector, a
// hook). Then the typed links between its items (ADR-0015 §6, level 7), each read "A, the kind, B" with who made it.
// Links are made, confirmed and rejected on a source's page; this section only reads. Everything is read on the
// server, so it works without JavaScript.

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const WAY_ICONS: Record<OriginWay, IconName> = { export: 'import', library: 'document', connector: 'connector', hook: 'hook' };

/** One end of a link: the item's title, to its reading view. */
function End({ end }: { end: { id: string; title: string } }) {
  return (
    <a className={s.linkEnd} href={`/sources/${end.id}/read`}>
      {end.title || 'Untitled source'}
    </a>
  );
}

function LinkRow({ row }: { row: ProjectLink }) {
  const { link } = row;
  const elsewhere = [row.fromHere === false ? link.fromSource : null, row.toHere === false ? link.toSource : null].filter(e => e !== null);
  return (
    <li className={s.linkRow} data-testid="project-link" data-link={link.id} data-kind={link.kind} data-state={link.state}>
      <p className={s.linkSentence}>
        <End end={link.fromSource} />
        <span className="tag" data-code={link.kind} title={codeTitle(linkKindTerms, link.kind)} data-testid="project-link-kind">
          {labelOf(linkKindTerms, link.kind)}
        </span>
        <End end={link.toSource} />
      </p>
      <p className={s.rowMeta}>
        <span data-code={link.madeBy} title={codeTitle(linkMadeByTerms, link.madeBy)}>{labelOf(linkMadeByTerms, link.madeBy)}</span>
        {` · ${formatDay(row.at)}`}
        {elsewhere.map(e => (
          <span key={e.id} data-testid="project-link-elsewhere">{` · “${e.title || 'Untitled source'}” is not filed in this project`}</span>
        ))}
      </p>
      {link.state === 'suggested' ? (
        <a className={s.link} href={sourceLinksHref(link.fromSource.id)} data-testid="project-link-review">
          Review<span className="visually-hidden"> this suggested link on the page of “{link.fromSource.title}”</span>
        </a>
      ) : null}
    </li>
  );
}

/** `loaded`: the batches, connected assistants and links the project's page call already read; else read here. */
export async function ProjectConnections({
  projectId, sources, loaded,
}: { projectId: string; sources: Result<BrowseResponse>; loaded?: ProjectPageResponse['connections'] }) {
  const items = sources.ok ? sources.data.items.map(i => i.source) : [];
  const total = sources.ok ? sources.data.total : 0;
  const allRead = sources.ok && items.length >= total;
  const linked = items.slice(0, LINKS_READ);
  const [batches, actors, linkList] = loaded ? [
    loaded.batches ? { ok: true as const, data: loaded.batches } : { ok: false as const, problem: { code: 'role_not_allowed', message: 'Not allowed.' } },
    { ok: true as const, data: loaded.connectors },
    linked.length ? { ok: true as const, data: loaded.links } : null,
  ] as const : await Promise.all([
    // Names of export projects. Only someone who may bring things in lists import batches; without them the rows are
    // less named, never missing, so a refusal here is not shown.
    apiTry<ImportBatchView[]>('/v1/import-batches'),
    apiTry<ActorView[]>('/v1/actors'),
    // The links of every source read, in one call (project API rules: no call per source).
    linked.length ? apiTry<LinkView[]>(`/v1/links${query({ sourceIds: linked.map(source => source.id).join(',') })}`) : null,
  ]);
  const linkLists = linkList ? [linkList] : [];
  const { origins, others } = projectOrigins(projectId, items, batches.ok ? batches.data : null, actors.ok ? actors.data : null);
  const failed = linkLists.flatMap(r => (r.ok ? [] : [r.problem]));
  const { confirmed, suggested } = projectLinks(
    linkLists.flatMap(r => (r.ok ? [r.data] : [])),
    allRead ? new Set(items.map(i => i.id)) : null,
  );
  const links = [...confirmed, ...suggested];

  return (
    <section aria-labelledby="connections-title">
      <h2 id="connections-title" className="visually-hidden">Connections</h2>
      <section className={`card ${s.card}`} aria-labelledby="origins-title" data-testid="project-origins">
        <h3 id="origins-title" className={s.cardTitle}>Where it comes from</h3>
        {!sources.ok ? (
          <ProblemNotice problem={sources.problem} title="Where it comes from could not be loaded." />
        ) : origins.length ? (
          <ul className={s.rows}>
            {origins.map(o => (
              <li key={o.key} className={s.origin} data-testid="project-origin" data-way={o.way}>
                <span className={s.tile}>
                  <Icon name={WAY_ICONS[o.way]} />
                </span>
                <span className={s.rowText}>
                  <span className={s.rowTitle}>{o.title}</span>
                  <span className={s.rowMeta}>{o.meta}</span>
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className={s.empty}>
            Nothing filed here came from an export, a connected assistant or the Claude Code hook yet; each way in will be listed
            here with what it saves.
          </p>
        )}
        {sources.ok && others ? (
          <p className={s.hint} data-testid="project-origins-others">
            {others === 1 ? 'One more was' : `The other ${others} were`} added in POII itself: pasted, uploaded or asked in Ask POII.
          </p>
        ) : null}
        {sources.ok && !allRead ? (
          <p className={s.hint} data-testid="project-origins-cut">
            Read from the newest {ORIGINS_READ} of its {total} sources.
          </p>
        ) : null}
      </section>

      <section className={`card ${s.card}`} aria-labelledby="links-title" data-testid="project-links">
        <h3 id="links-title" className={s.cardTitle}>Links between its items</h3>
        {failed.length ? (
          <ProblemNotice problem={failed[0]!} title={`The links of ${plural(failed.length, 'source', 'sources')} could not be loaded.`} />
        ) : null}
        {links.length ? (
          <ul className={s.rows}>
            {links.map(row => (
              <LinkRow key={row.link.id} row={row} />
            ))}
          </ul>
        ) : sources.ok && !failed.length ? (
          <p className={s.empty}>
            No chats or files here are linked yet; a link made on a source’s page, such as one that replaces or supports another,
            will be listed here.
          </p>
        ) : null}
        {total > LINKS_READ ? (
          <p className={s.hint} data-testid="project-links-cut">
            The links of the newest {LINKS_READ} of its {total} sources. Every link of a source is on its own page.
          </p>
        ) : null}
      </section>
    </section>
  );
}
