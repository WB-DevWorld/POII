import type { Metadata } from 'next';
import { cache } from 'react';
import type { BrowseResponse, CurrentDecision, FolderView, ProjectPageResponse, RecordSummary, SourceView } from '@poii/contracts';
import { ReviewBadge } from '@/components/Badges';
import { Icon } from '@/components/Icon';
import { ProblemNotice } from '@/components/ProblemNotice';
import { apiTry, query, type Result } from '@/lib/api';
import { filesHref } from '@/lib/files';
import { formatDay, sourceOrigin } from '@/lib/format';
import { waitingTag } from '@/lib/home';
import { browseViewTerms, codeTitle, labelOf, recordKindTerms, reviewStateTerms, sourceKindTerms } from '@/lib/labels';
import { meTry } from '@/lib/me';
import { first, type SearchParams } from '@/lib/notices';
import { LINKS_READ, ORIGINS_READ } from '@/lib/project-connections';
import {
  PROJECT_LIST, PROJECT_SECTIONS, PROJECT_SECTION_LABELS, isChat, projectHref, sectionOf, sourceRowHref, type ProjectSection,
} from '@/lib/project-page';
import { shortQuote } from '@/lib/short-quote';
import { suggestionsHref } from '@/lib/suggestions';
import { ProjectActivity } from './ProjectActivity';
import { ProjectConnections } from './ProjectConnections';
import { ProjectTimelineList } from './ProjectTimelineList';
import s from './project.module.css';

// A project's own page (ADR-0023 §4, step 4): what it is, where it stands, its chats, files and records, and where they
// come from, in six sections: Overview (its last five weeks, ProjectActivity.tsx), Chats, Files and folders, Records, Timeline (ProjectTimelineList.tsx, part of the launch
// by the owner's decision of 2026-12-25) and Connections (ProjectConnections.tsx). The sections are links, each its own address, so
// the page works without JavaScript and a section can be linked to. Filing, folders and the rest of organising stay in
// All files and folders, which every section links to. Each part is a card; a row leads with its words (§6): a stands
// row with its state in a tag, then the sentence, then the date; a chat or file with its title, then where it came
// from and when, then what waits in it. Adding a source from here files it in this project. Nothing else here is
// written; it only reads.

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The newest sources read for the Chats section: chats are told apart from files by their kind, on this side. */
const CHATS_READ = 200;
/** How many of each list the Overview shows before "All …". */
const OVERVIEW_ROWS = 3;

/**
 * The project with its section's parts, in one call (owner's page budget, `GET /v1/projects/:id/page`), shared by the
 * title and the page.
 */
const projectPage = cache(async (id: string, section: ProjectSection, offset: number): Promise<Result<ProjectPageResponse> | null> => {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const sourcesLimit = section === 'chats' ? CHATS_READ : section === 'connections' ? ORIGINS_READ : PROJECT_LIST;
  return apiTry<ProjectPageResponse>(`/v1/projects/${encodeURIComponent(id)}/page${query({
    section, sourcesLimit, offset: (section === 'files' || section === 'timeline') && offset ? offset : undefined, linksRead: section === 'connections' ? LINKS_READ : undefined,
  })}`);
});

/** Records lists every decision: the page's call gives the first ones, and the rest is read from where they end. */
async function allDecisions(page: ProjectPageResponse): Promise<Result<CurrentDecision[]> | null> {
  if (!page.decisions) return null;
  if (!page.decisionsNextCursor) return { ok: true, data: page.decisions };
  const rest = await apiTry<CurrentDecision[]>(`/v1/decisions/current${query({ projectId: page.project.id, cursor: page.decisionsNextCursor })}`);
  return rest.ok ? { ok: true, data: [...page.decisions, ...rest.data] } : rest;
}

const pageArgs = async (params: Promise<{ id: string }>, searchParams: SearchParams) => {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  return { id, sp, section: sectionOf(first(sp.section)), offset: Math.max(0, Number(first(sp.offset) ?? 0) || 0) };
};

export async function generateMetadata({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }): Promise<Metadata> {
  const { id, section, offset } = await pageArgs(params, searchParams);
  const page = await projectPage(id, section, offset);
  return { title: (page?.ok ? page.data.project.name : undefined) ?? 'Project' };
}

/** "Chat import from ChatGPT": the kind in its one label, and the app it came from when the source names one. */
function SourceFrom({ source }: { source: SourceView }) {
  const from = sourceOrigin(source, '').label;
  return (
    <>
      <span data-code={source.kind} title={codeTitle(sourceKindTerms, source.kind)}>{labelOf(sourceKindTerms, source.kind)}</span>
      {from ? ` from ${from}` : ''}
    </>
  );
}

function SourceRow({ source }: { source: SourceView }) {
  const chat = isChat(source);
  return (
    <li data-testid="project-source" data-source={source.id}>
      <a className={s.row} href={sourceRowHref(source)}>
        <span className={`${s.tile} ${chat ? s.tileChat : ''}`}>
          <Icon name={chat ? 'chat' : 'document'} />
        </span>
        <span className={s.rowText}>
          <span className={s.rowTitle}>{sourceOrigin(source, '').title}</span>
          <span className={s.rowMeta}>
            <SourceFrom source={source} /> · {formatDay(source.createdAt)}
          </span>
        </span>
        {source.candidateCount || source.archivedAt ? (
          <span className={s.rowTags}>
            {source.candidateCount ? (
              <span className="tag warn" data-code="candidate" data-testid="project-source-waiting">{waitingTag(source.candidateCount)}</span>
            ) : null}
            {source.archivedAt ? <span className="tag warn">Archived</span> : null}
          </span>
        ) : null}
      </a>
    </li>
  );
}

/** A row of "Where this project stands": its state in a tag, the sentence, then the date or the way on (proto l.219). */
function StandRow({ tag, children, end, ...data }: { tag: React.ReactNode; children: React.ReactNode; end: React.ReactNode } & Record<`data-${string}`, string>) {
  return (
    <li className={s.stand} {...data}>
      <span className={s.standTag}>{tag}</span>
      <span className={s.standText}>{children}</span>
      <span className={s.standEnd}>{end}</span>
    </li>
  );
}

function DecisionRow({ d }: { d: CurrentDecision }) {
  const evidence = d.primaryEvidence;
  return (
    <StandRow
      data-testid="project-decision"
      data-record-id={d.record.id}
      tag={<span className="tag ok" data-code="decided_now" title={codeTitle(browseViewTerms, 'decided_now')}>{labelOf(browseViewTerms, 'decided_now')}</span>}
      end={formatDay(d.approval.approvedAt)}
    >
      <a className={s.standTitle} href={`/records/${d.record.id}`}>{d.record.title}</a>
      {evidence?.available && evidence.locator.excerpt ? (
        <blockquote className={s.quote} data-testid="project-decision-quote">{shortQuote(evidence.locator.excerpt)}</blockquote>
      ) : null}
    </StandRow>
  );
}

function QuestionRow({ q }: { q: RecordSummary }) {
  return (
    <StandRow
      data-testid="project-question"
      data-record-id={q.id}
      tag={<span className={`tag ${s.open}`} data-code={q.kind} title={codeTitle(recordKindTerms, q.kind)}>{labelOf(recordKindTerms, q.kind)}</span>}
      end={formatDay(q.recordedAt)}
    >
      <a className={s.standTitle} href={`/records/${q.id}`}>{q.title}</a>
      {q.reviewState === 'confirmed' ? null : (
        <span className={s.standMeta}>
          <ReviewBadge state={q.reviewState} />
        </span>
      )}
    </StandRow>
  );
}

/** A source of this project with records awaiting review, and the way to review them where they were said. */
function ReviewRow({ source }: { source: SourceView }) {
  const title = sourceOrigin(source, '').title;
  return (
    <StandRow
      data-testid="project-review"
      data-source={source.id}
      tag={<span className="tag warn" data-code="candidate" title={codeTitle(reviewStateTerms, 'candidate')}>{labelOf(reviewStateTerms, 'candidate')}</span>}
      end={
        <a className={s.link} href={`/sources/${source.id}/read?show=waiting`}>
          Review<span className="visually-hidden"> {title}</span>
        </a>
      }
    >
      {plural(source.candidateCount, 'record', 'records')} to review in “{title}”
    </StandRow>
  );
}

function Rows<T>({ result, rows, empty, title, children }: {
  result: Result<unknown>; rows: T[]; empty: string; title: string; children: (row: T) => React.ReactNode;
}) {
  if (!result.ok) return <ProblemNotice problem={result.problem} title={`${title} could not be loaded.`} />;
  if (!rows.length) return <p className={s.empty}>{empty}</p>;
  return <ul className={s.rows}>{rows.map(children)}</ul>;
}

/** A card's heading with the way to all of it at the right ("All 183", proto l.223). */
function CardHead({ id, title, href, link }: { id: string; title: string; href: string; link: React.ReactNode }) {
  return (
    <div className={s.cardHead}>
      <h2 id={id}>{title}</h2>
      <a className={s.link} href={href}>{link}</a>
    </div>
  );
}

export default async function ProjectPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }) {
  const { id, section, offset } = await pageArgs(params, searchParams);
  // Who is asking comes from the menu's own call (lib/me), so this adds none.
  const [page, me] = await Promise.all([projectPage(id, section, offset), meTry()]);
  const project = page?.ok ? page.data.project : undefined;

  if (!project || !page?.ok) {
    return (
      <section>
        <h1>Project</h1>
        {!page || !page.ok && page.problem.status === 404 ? (
          <p className="notice warn" role="status" data-testid="project-gone">
            This project is not there any more. It may have been removed. <a href="/files">Back to All files and folders</a>
          </p>
        ) : !page.ok ? (
          <ProblemNotice problem={page.problem} title="The project could not be loaded." />
        ) : null}
      </section>
    );
  }

  const part = <T,>(value: T | null): Result<T> | null => (value === null ? null : { ok: true, data: value });
  const decisions = section === 'records' ? await allDecisions(page.data) : part<CurrentDecision[]>(page.data.decisions);
  const questions = part<RecordSummary[]>(page.data.questions);
  const sources: Result<BrowseResponse> = { ok: true, data: page.data.browse };
  const folders = part<FolderView[]>(page.data.folders);
  const waiting = page.data.waiting === null ? null : { ok: true as const, data: { total: page.data.waiting } };
  const items = sources.ok && section !== 'records' && section !== 'connections' ? sources.data.items.map(i => i.source) : [];
  const total = sources.ok ? sources.data.total : 0;
  const chats = items.filter(isChat);
  const files = items.filter(source => !isChat(source));
  const toReview = items.filter(source => source.candidateCount > 0 && !source.archivedAt).slice(0, OVERVIEW_ROWS);
  const topFolders = folders?.ok ? folders.data.filter(f => !f.parentFolderId) : [];
  const waitingHere = waiting?.ok ? waiting.data.total : 0;
  const description = project.description.trim();
  const archived = !!project.archivedAt;
  // Adding a source from here files it in this project (sources/new reads `?project=`).
  const addHref = `/sources/new?project=${project.id}`;
  // "Ask in this project", the page's main button where it can work: AI is on, the person may ask with it, and what is
  // filed here is not kept from AI. Ask POII opens on Work with a model, looking in this project (`?project=`).
  const mayAsk = !project.neverSendDefault && me.ok && me.data.aiEnabled && me.data.capabilities.canPropose && (me.data.allowed?.includes('ai_execute') ?? false);
  const { counts, activity } = page.data;
  const tabCounts: Partial<Record<ProjectSection, number>> = { chats: counts.chats, files: total, records: counts.records };
  const nothingYet =
    section === 'overview' && !!decisions?.ok && !decisions.data.length && !!questions?.ok && !questions.data.length && sources.ok && total === 0;
  const standRows = [
    ...(decisions?.ok ? decisions.data.slice(0, OVERVIEW_ROWS).map(d => <DecisionRow key={d.record.id} d={d} />) : []),
    ...(questions?.ok ? questions.data.slice(0, OVERVIEW_ROWS).map(q => <QuestionRow key={q.id} q={q} />) : []),
    ...toReview.map(source => <ReviewRow key={source.id} source={source} />),
  ];

  return (
    <section className={s.project}>
      <header className={s.head}>
        <nav aria-label="Where you are" className={s.crumbs}>
          <a href="/files">All files and folders</a> <span aria-hidden="true">›</span> Projects
        </nav>
        <div className={s.headRow}>
          <div className={s.lead}>
            <div className={s.titleRow}>
              <h1>{project.name}</h1>
              {archived ? <span className="tag warn" data-testid="project-archived">Archived</span> : null}
              {project.neverSendDefault ? <span className="tag warn" data-testid="project-never-send">Never sent to AI</span> : null}
            </div>
            <p className={s.purpose} data-testid="project-purpose">
              {description || 'What was said, decided and brought in for this project, and where each part came from.'}
            </p>
            {project.archivedAt ? (
              <p className={s.note}>
                Archived on {formatDay(project.archivedAt)}. What is filed in it stays here to read; nothing new can be filed in it.
              </p>
            ) : null}
          </div>
          {project.archivedAt ? null : (
            <p className={`${s.actions} ${s.headActions}`} data-testid="project-bring-in">
              <a className={`button secondary ${s.bringIn}`} href="/imports/library/new"><Icon name="import" />Bring in an export or files</a>
              <a className={mayAsk ? 'button secondary' : 'button'} href={addHref} data-testid="project-add-source"><Icon name="plus" />Add a source</a>
              {mayAsk ? (
                <a className="button" href={`/ask?mode=model&project=${project.id}`} data-testid="project-ask"><Icon name="spark" />Ask in this project</a>
              ) : null}
            </p>
          )}
        </div>
      </header>

      <nav className={s.sections} aria-label="Project sections" data-testid="project-sections">
        <ul>
          {PROJECT_SECTIONS.map(key => (
            <li key={key}>
              <a href={projectHref(project.id, key)} aria-current={key === section ? 'page' : undefined} data-code={key}>
                {PROJECT_SECTION_LABELS[key]}
                {tabCounts[key] === undefined ? null : (
                  <>
                    {' '}
                    <span className={s.count} data-testid={`project-${key}-count`}>{tabCounts[key]}</span>
                  </>
                )}
              </a>
            </li>
          ))}
        </ul>
      </nav>

      {nothingYet ? (
        <section className={`card ${s.card} ${s.nothing}`} aria-labelledby="nothing-yet" data-testid="project-empty">
          <h2 id="nothing-yet">Nothing is filed here yet</h2>
          {archived ? (
            <p>This project was archived before anything was filed in it.</p>
          ) : (
            <>
              <p>
                Bring in a conversation or a file here, or file one you already have from All files and folders. What is decided in
                it then shows here.
              </p>
              <p className={s.actions}>
                <a className="button" href={addHref}>Add a source</a>
                <a className="button secondary" href={filesHref({ project: project.id })}>All files and folders</a>
              </p>
            </>
          )}
        </section>
      ) : null}

      {section === 'overview' && !nothingYet ? (
        <div className={s.overview}>
          {activity && !archived ? <ProjectActivity activity={activity} /> : null}
          <section className={`card ${s.card} ${s.stands}`} aria-labelledby="stands">
            <h2 id="stands">Where this project stands</h2>
            <p className={s.hint}>Decisions in force, questions still open and what waits for review, from the sources filed here.</p>
            {decisions && !decisions.ok ? <ProblemNotice problem={decisions.problem} title="The decisions could not be loaded." /> : null}
            {questions && !questions.ok ? <ProblemNotice problem={questions.problem} title="The open questions could not be loaded." /> : null}
            {standRows.length ? (
              <ul className={s.rows}>{standRows}</ul>
            ) : decisions?.ok && questions?.ok ? (
              <p className={s.empty}>Nothing decided here yet, and no open questions.</p>
            ) : null}
            {waitingHere ? (
              <p className={s.more}>
                <a href={suggestionsHref({ where: { kind: 'project', id: project.id } })} data-testid="project-suggestions">
                  {plural(waitingHere, 'suggestion', 'suggestions')} for labels and folders waiting here
                </a>
              </p>
            ) : null}
            <p className={s.more}>
              <a href={projectHref(project.id, 'records')}>All records of this project</a>
            </p>
          </section>
          <div className={s.stack}>
          <section className={`card ${s.card}`} aria-labelledby="latest-chats">
            <CardHead id="latest-chats" title="Latest chats" href={projectHref(project.id, 'chats')} link={<>All {counts.chats}<span className="visually-hidden"> chats</span></>} />
            <Rows result={sources} rows={chats.slice(0, OVERVIEW_ROWS)} empty="No chats filed here yet." title="The chats">
              {source => <SourceRow key={source.id} source={source} />}
            </Rows>
          </section>
          <section className={`card ${s.card}`} aria-labelledby="latest-files">
            <CardHead
              id="latest-files"
              title="Files"
              href={projectHref(project.id, 'files')}
              link={
                sources.ok ? (
                  <>
                    All {total}<span className="visually-hidden"> files and folders</span>
                  </>
                ) : (
                  'All files and folders'
                )
              }
            />
            <Rows result={sources} rows={files.slice(0, OVERVIEW_ROWS)} empty="No files filed here yet." title="The files">
              {source => <SourceRow key={source.id} source={source} />}
            </Rows>
          </section>
          </div>
        </div>
      ) : null}

      {section === 'chats' ? (
        <section aria-labelledby="chats-title">
          <h2 id="chats-title" className="visually-hidden">Chats</h2>
          <p className={s.hint}>Conversations brought in and Ask POII chats filed in this project, newest first.</p>
          <div className={`card ${s.card}`}>
            <Rows result={sources} rows={chats} empty="No chats filed here yet." title="The chats">
              {source => <SourceRow key={source.id} source={source} />}
            </Rows>
          </div>
          {total > CHATS_READ ? (
            <p className={s.hint} data-testid="project-chats-cut">
              These are the chats among the newest {CHATS_READ} of its {total} sources.{' '}
              <a href={filesHref({ project: project.id, scope: 'all' })}>All files and folders</a> lists every one.
            </p>
          ) : null}
        </section>
      ) : null}

      {section === 'files' ? (
        <section aria-labelledby="files-title">
          <h2 id="files-title" className="visually-hidden">Files and folders</h2>
          <p className={s.hint}>
            Everything filed in this project, its folders included, newest first. To file, move or make folders, open it in{' '}
            <a href={filesHref({ project: project.id })} data-testid="project-organise">All files and folders</a>.
          </p>
          <div className={`card ${s.card}`}>
            {topFolders.length && !offset ? (
              <ul className={s.rows} data-testid="project-folders">
                {topFolders.map(f => (
                  <li key={f.id}>
                    <a className={s.row} href={filesHref({ project: project.id, folder: f.id })}>
                      <span className={s.tile}>
                        <Icon name="files" />
                      </span>
                      <span className={s.rowText}>
                        <span className={s.rowTitle}>{f.name}</span>
                        <span className={s.rowMeta}>Folder · {plural(f.sourceCount, 'source', 'sources')}</span>
                      </span>
                    </a>
                  </li>
                ))}
              </ul>
            ) : null}
            <Rows result={sources} rows={items} empty="Nothing filed here yet." title="The files">
              {source => <SourceRow key={source.id} source={source} />}
            </Rows>
          </div>
          {total > 0 ? (
            <nav className={s.pager} aria-label="Pages of this list">
              <span>{items.length === total ? `Showing all ${total}` : `Showing ${offset + 1}–${offset + items.length} of ${total}`}</span>
              {offset > 0 ? <a href={projectHref(project.id, 'files', Math.max(0, offset - PROJECT_LIST))}>Previous</a> : null}
              {offset + items.length < total ? <a href={projectHref(project.id, 'files', offset + items.length)}>Next</a> : null}
            </nav>
          ) : null}
        </section>
      ) : null}

      {section === 'records' ? (
        <section aria-labelledby="records-title">
          <h2 id="records-title" className="visually-hidden">Records</h2>
          <p className={s.hint}>
            Decisions in force and questions still open that quote a source filed in this project. What waits for review is in{' '}
            <a href="/records?reviewState=candidate">Waiting for review</a>; every record is in <a href="/records">Records</a>.
          </p>
          <section className={`card ${s.card}`} aria-labelledby="decided-title">
            <h3 id="decided-title" className={s.cardTitle}>Decided now</h3>
            {decisions ? (
              <Rows result={decisions} rows={decisions.ok ? decisions.data : []} empty="Nothing decided here yet." title="The decisions">
                {d => <DecisionRow key={d.record.id} d={d} />}
              </Rows>
            ) : null}
          </section>
          <section className={`card ${s.card}`} aria-labelledby="open-title">
            <h3 id="open-title" className={s.cardTitle}>Still open</h3>
            {questions ? (
              <Rows result={questions} rows={questions.ok ? questions.data : []} empty="No open questions." title="The open questions">
                {q => <QuestionRow key={q.id} q={q} />}
              </Rows>
            ) : null}
          </section>
        </section>
      ) : null}

      {section === 'timeline' && page.data.timeline ? (
        <ProjectTimelineList
          projectId={project.id}
          timeline={page.data.timeline}
          offset={offset}
          sourceRow={source => <SourceRow key={source.id} source={source} />}
        />
      ) : null}

      {section === 'connections' ? <ProjectConnections projectId={project.id} sources={sources} loaded={page.data.connections} /> : null}
    </section>
  );
}
