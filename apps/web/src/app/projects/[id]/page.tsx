import type { Metadata } from 'next';
import type { BrowseResponse, CurrentDecision, FolderView, ProjectView, RecordSummary, SourceView, SuggestionsResponse } from '@poii/contracts';
import { KindBadge, ReviewBadge } from '@/components/Badges';
import { Icon } from '@/components/Icon';
import { ProblemNotice } from '@/components/ProblemNotice';
import { apiTry, type Result } from '@/lib/api';
import { filesHref } from '@/lib/files';
import { formatDay } from '@/lib/format';
import { labelOf, sourceKindTerms } from '@/lib/labels';
import { first, type SearchParams } from '@/lib/notices';
import {
  PROJECT_LIST, PROJECT_SECTIONS, PROJECT_SECTION_LABELS, isChat, projectHref, sectionOf, type ProjectSection,
} from '@/lib/project-page';
import { suggestionsApiPath, suggestionsHref } from '@/lib/suggestions';
import s from './project.module.css';

// A project's own page (ADR-0023 §4, step 4): what it is, where it stands, and its chats, files and records, in four
// sections: Overview, Chats, Files and folders, Records. Timeline and Connections join when they exist. The sections
// are links, each its own address, so the page works without JavaScript and a section can be linked to. Filing,
// folders and the rest of organising stay in All files and folders, which every section links to. Rows lead with the
// words (a title), then the kind in a tag and the date (§6). Nothing here is written; it only reads.

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The newest sources read for the Chats section: chats are told apart from files by their kind, on this side. */
const CHATS_READ = 200;
/** How many of each list the Overview shows before "All …". */
const OVERVIEW_ROWS = 3;

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const projects = await apiTry<ProjectView[]>('/v1/projects?archived=true');
  return { title: (projects.ok ? projects.data.find(p => p.id === id)?.name : undefined) ?? 'Project' };
}

function SourceRow({ source }: { source: SourceView }) {
  return (
    <li className={s.row} data-testid="project-source" data-source={source.id}>
      <span className={s.rowIcon}>
        <Icon name={isChat(source) ? 'chat' : 'document'} />
      </span>
      <span className={s.rowText}>
        <a className={s.rowTitle} href={`/sources/${source.id}/read`}>{source.title}</a>
        <span className={s.rowMeta}>
          <span data-code={source.kind}>{labelOf(sourceKindTerms, source.kind)}</span> · {formatDay(source.createdAt)}
          {source.candidateCount ? ` · ${plural(source.candidateCount, 'suggestion', 'suggestions')} waiting for review` : ''}
          {source.archivedAt ? (
            <>
              {' · '}
              <span className="tag warn">Archived</span>
            </>
          ) : null}
        </span>
      </span>
    </li>
  );
}

function DecisionRow({ d }: { d: CurrentDecision }) {
  return (
    <li className={s.row} data-testid="project-decision" data-record-id={d.record.id}>
      <span className={s.rowText}>
        <a className={s.rowTitle} href={`/records/${d.record.id}`}>{d.record.title}</a>
        <span className={s.rowMeta}>
          <span className="tag ok" data-code="decided_now">Decided</span> confirmed {formatDay(d.approval.approvedAt)} by {d.approval.approvedByDisplayName}
        </span>
      </span>
    </li>
  );
}

function QuestionRow({ q }: { q: RecordSummary }) {
  return (
    <li className={s.row} data-testid="project-question" data-record-id={q.id}>
      <span className={s.rowText}>
        <a className={s.rowTitle} href={`/records/${q.id}`}>{q.title}</a>
        <span className={s.rowMeta}>
          <KindBadge kind={q.kind} /> {q.reviewState === 'confirmed' ? null : <ReviewBadge state={q.reviewState} />} saved {formatDay(q.recordedAt)}
        </span>
      </span>
    </li>
  );
}

function Rows<T>({ result, rows, empty, title, children }: {
  result: Result<unknown>; rows: T[]; empty: string; title: string; children: (row: T) => React.ReactNode;
}) {
  if (!result.ok) return <ProblemNotice problem={result.problem} title={`${title} could not be loaded.`} />;
  if (!rows.length) return <p className={s.empty}>{empty}</p>;
  return <ul className={s.rows}>{rows.map(children)}</ul>;
}

export default async function ProjectPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const section: ProjectSection = sectionOf(first(sp.section));
  const offset = Math.max(0, Number(first(sp.offset) ?? 0) || 0);
  const projects = await apiTry<ProjectView[]>('/v1/projects?archived=true');
  const project = projects.ok ? projects.data.find(p => p.id === id) : undefined;

  if (!project) {
    return (
      <section>
        <h1>Project</h1>
        {projects.ok ? (
          <p className="notice warn" role="status" data-testid="project-gone">
            This project is not there any more. It may have been removed. <a href="/files">Back to All files and folders</a>
          </p>
        ) : (
          <ProblemNotice problem={projects.problem} title="The project could not be loaded." />
        )}
      </section>
    );
  }

  const inProject = `projectId=${project.id}`;
  const [decisions, questions, sources, folders, waiting] = await Promise.all([
    section === 'overview' || section === 'records' ? apiTry<CurrentDecision[]>(`/v1/decisions/current?${inProject}`) : null,
    section === 'overview' || section === 'records' ? apiTry<RecordSummary[]>(`/v1/questions/open?${inProject}`) : null,
    section === 'records'
      ? null
      : apiTry<BrowseResponse>(
          `/v1/browse?${inProject}&scope=all&limit=${section === 'chats' ? CHATS_READ : PROJECT_LIST}&offset=${section === 'files' ? offset : 0}`,
        ),
    section === 'files' ? apiTry<FolderView[]>(`/v1/projects/${project.id}/folders`) : null,
    section === 'overview' ? apiTry<SuggestionsResponse>(suggestionsApiPath({ where: { kind: 'project', id: project.id }, limit: 1 })) : null,
  ]);
  const items = sources?.ok ? sources.data.items.map(i => i.source) : [];
  const total = sources?.ok ? sources.data.total : 0;
  const chats = items.filter(isChat);
  const files = items.filter(source => !isChat(source));
  const topFolders = folders?.ok ? folders.data.filter(f => !f.parentFolderId) : [];
  const waitingHere = waiting?.ok ? waiting.data.total : 0;
  const description = project.description.trim();

  return (
    <section className={s.project}>
      <header className={s.head}>
        <nav aria-label="Where you are" className={s.crumbs}>
          <a href="/files">All files and folders</a> <span aria-hidden="true">›</span> Projects
        </nav>
        <div className={s.titleRow}>
          <h1>{project.name}</h1>
          {project.archivedAt ? <span className="tag warn" data-testid="project-archived">Archived</span> : null}
          {project.neverSendDefault ? <span className="tag warn" data-testid="project-never-send">Never sent to AI</span> : null}
        </div>
        <p className={s.purpose} data-testid="project-purpose">
          {description || 'What was said, decided and brought in for this project, and where each part came from.'}
        </p>
        {project.archivedAt ? (
          <p className={s.note}>
            Archived on {formatDay(project.archivedAt)}. What is filed in it stays here to read; nothing new can be filed in it.
          </p>
        ) : (
          <p className={s.actions} data-testid="project-bring-in">
            <a className="button" href="/sources/new">Add a source</a>
            <a className="button secondary" href="/imports/library/new">Bring in an export or files</a>
          </p>
        )}
      </header>

      <nav className={s.sections} aria-label="Project sections" data-testid="project-sections">
        <ul>
          {PROJECT_SECTIONS.map(key => (
            <li key={key}>
              <a href={projectHref(project.id, key)} aria-current={key === section ? 'page' : undefined} data-code={key}>
                {PROJECT_SECTION_LABELS[key]}
              </a>
            </li>
          ))}
        </ul>
      </nav>

      {section === 'overview' ? (
        <div className={s.overview}>
          <section aria-labelledby="stands">
            <h2 id="stands">Where this project stands</h2>
            <p className={s.hint}>Decisions in force and questions still open, from the sources filed in this project.</p>
            {decisions ? (
              <Rows result={decisions} rows={decisions.ok ? decisions.data.slice(0, OVERVIEW_ROWS) : []} empty="Nothing decided here yet." title="The decisions">
                {d => <DecisionRow key={d.record.id} d={d} />}
              </Rows>
            ) : null}
            {questions ? (
              <Rows result={questions} rows={questions.ok ? questions.data.slice(0, OVERVIEW_ROWS) : []} empty="No open questions." title="The open questions">
                {q => <QuestionRow key={q.id} q={q} />}
              </Rows>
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
          <section aria-labelledby="latest-chats">
            <h2 id="latest-chats">Latest chats</h2>
            {sources ? (
              <Rows result={sources} rows={chats.slice(0, OVERVIEW_ROWS)} empty="No chats filed here yet." title="The chats">
                {source => <SourceRow key={source.id} source={source} />}
              </Rows>
            ) : null}
            <p className={s.more}>
              <a href={projectHref(project.id, 'chats')}>All chats</a>
            </p>
          </section>
          <section aria-labelledby="latest-files">
            <h2 id="latest-files">Files</h2>
            {sources ? (
              <Rows result={sources} rows={files.slice(0, OVERVIEW_ROWS)} empty="No files filed here yet." title="The files">
                {source => <SourceRow key={source.id} source={source} />}
              </Rows>
            ) : null}
            <p className={s.more}>
              <a href={projectHref(project.id, 'files')}>All files and folders</a>
            </p>
          </section>
        </div>
      ) : null}

      {section === 'chats' && sources ? (
        <section aria-labelledby="chats-title">
          <h2 id="chats-title">Chats</h2>
          <p className={s.hint}>Conversations brought in and Ask POII chats filed in this project, newest first.</p>
          <Rows result={sources} rows={chats} empty="No chats filed here yet." title="The chats">
            {source => <SourceRow key={source.id} source={source} />}
          </Rows>
          {total > CHATS_READ ? (
            <p className={s.hint} data-testid="project-chats-cut">
              These are the chats among the newest {CHATS_READ} of its {total} sources.{' '}
              <a href={filesHref({ project: project.id, scope: 'all' })}>All files and folders</a> lists every one.
            </p>
          ) : null}
        </section>
      ) : null}

      {section === 'files' && sources ? (
        <section aria-labelledby="files-title">
          <h2 id="files-title">Files and folders</h2>
          <p className={s.hint}>
            Everything filed in this project, its folders included, newest first. To file, move or make folders, open it in{' '}
            <a href={filesHref({ project: project.id })} data-testid="project-organise">All files and folders</a>.
          </p>
          {topFolders.length && !offset ? (
            <ul className={s.rows} data-testid="project-folders">
              {topFolders.map(f => (
                <li key={f.id} className={s.row}>
                  <span className={s.rowIcon}>
                    <Icon name="files" />
                  </span>
                  <span className={s.rowText}>
                    <a className={s.rowTitle} href={filesHref({ project: project.id, folder: f.id })}>{f.name}</a>
                    <span className={s.rowMeta}>Folder · {plural(f.sourceCount, 'source', 'sources')}</span>
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
          <Rows result={sources} rows={items} empty="Nothing filed here yet." title="The files">
            {source => <SourceRow key={source.id} source={source} />}
          </Rows>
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
          <h2 id="records-title">Records</h2>
          <p className={s.hint}>
            Decisions in force and questions still open that quote a source filed in this project. What waits for review is in{' '}
            <a href="/records?reviewState=candidate">Waiting for review</a>; every record is in <a href="/records">Records</a>.
          </p>
          <h3>Decided now</h3>
          {decisions ? (
            <Rows result={decisions} rows={decisions.ok ? decisions.data : []} empty="Nothing decided here yet." title="The decisions">
              {d => <DecisionRow key={d.record.id} d={d} />}
            </Rows>
          ) : null}
          <h3>Still open</h3>
          {questions ? (
            <Rows result={questions} rows={questions.ok ? questions.data : []} empty="No open questions." title="The open questions">
              {q => <QuestionRow key={q.id} q={q} />}
            </Rows>
          ) : null}
        </section>
      ) : null}
    </section>
  );
}
