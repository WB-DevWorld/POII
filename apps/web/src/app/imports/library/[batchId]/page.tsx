import type { Metadata } from 'next';
import type { ImportBatchView, ImportItemList, JobView, OrganisePending, ProjectView } from '@poii/contracts';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { JobWatcher } from '@/components/JobWatcher';
import { OrganiseLink } from '@/components/OrganiseLink';
import { ProblemNotice } from '@/components/ProblemNotice';
import { TechnicalDetails } from '@/components/TechnicalDetails';
import { apiTry } from '@/lib/api';
import { formatBytes } from '@/lib/backup';
import { formatDay, formatTime } from '@/lib/format';
import {
  codeTitle, importBatchStatusTerms, importDecisionTerms, importItemKindTerms, importItemStatusTerms, importOutcomeTerms, importStateTerms, labelOf,
} from '@/lib/labels';
import { first, type SearchParams } from '@/lib/notices';
import { filesHref } from '@/lib/files';
import { currentMe } from '@/lib/me';
import { listedCount, mayOrganise, pendingApiPath } from '@/lib/organise-pending';
import { acceptProjectsAction, decideAction, importAction } from '../actions';
import s from '../library.module.css';
import { uploadSummary } from '../naming';
import { nameOfUpload } from '../upload-name';
import { Crumbs } from '@/components/Crumbs';

export const metadata: Metadata = { title: 'Import library' };

const PAGE = 50;
const FILTERS = ['q', 'project', 'from', 'to', 'decision', 'state', 'kind', 'importStatus'] as const;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Params = Promise<{ batchId: string }>;

const PROVIDER: Record<string, string> = { chatgpt: 'ChatGPT', claude: 'Claude' };

const day = (iso: string | null) => (iso ? formatDay(iso) : 'date not known');
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const chars = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)} M characters` : n >= 1000 ? `${Math.round(n / 1000)} k characters` : `${n} characters`);

export default async function BatchPage({ params, searchParams }: { params: Params; searchParams: SearchParams }) {
  const { batchId } = await params;
  const sp = await searchParams;
  if (!ID.test(batchId)) {
    return (
      <p className="notice warn">
        This upload is not in the import library. <a href="/imports/library">Back to the import library</a>
      </p>
    );
  }
  const filter = Object.fromEntries(FILTERS.map(k => [k, (first(sp[k]) ?? '').trim()]).filter(([, v]) => v)) as Record<string, string>;
  const offset = Math.max(0, Number.parseInt(first(sp.offset) ?? '0', 10) || 0);
  const query = new URLSearchParams({ ...filter, offset: String(offset), limit: String(PAGE) });
  const importJobId = first(sp.importJob);
  const [batch, list, importJob] = await Promise.all([
    apiTry<ImportBatchView>(`/v1/import-batches/${batchId}`),
    apiTry<ImportItemList>(`/v1/import-batches/${batchId}/items?${query}`),
    importJobId && ID.test(importJobId) ? apiTry<JobView>(`/v1/jobs/${importJobId}`) : null,
  ]);
  if (!batch.ok) {
    return (
      <section className={s.library}>
        <h1>Import library</h1>
        <ProblemNotice problem={batch.problem} title="This upload could not be loaded." />
        <p>
          <a href="/imports/library">Back to the import library</a>
        </p>
      </section>
    );
  }
  const b = batch.data;
  const name = await nameOfUpload(b);
  // ADR-0021 §2, §10: one run for everything this batch brought in, offered to someone who may spend on AI while AI is
  // on, after how many of those sources have passages not organised yet (GET /v1/ai/organise/pending, read as the run
  // reads the batch: each source it brought in once). A link to the organising page: nothing is sent until a person
  // approves the run there. Without the count, N is how many items were brought in.
  const canRun = mayOrganise(await currentMe()) && b.progress.imported > 0;
  const pending = canRun ? await apiTry<OrganisePending>(pendingApiPath({ kind: 'import_batch', id: b.id })) : null;
  const broughtIn = pending?.ok ? listedCount(pending.data) : b.progress.imported;
  const here = `/imports/library/${b.id}`;
  // Projects to offer as a destination, only when an export project waits to be accepted.
  const waiting = b.projects.filter(p => !p.poiiProject);
  const poiiProjects = waiting.length ? await apiTry<ProjectView[]>('/v1/projects') : null;
  const link = (extra: Record<string, string | number | undefined>) => {
    const q = new URLSearchParams(filter);
    for (const [k, v] of Object.entries(extra)) if (v !== undefined && v !== '') q.set(k, String(v));
    const qs = q.toString();
    return `${here}${qs ? `?${qs}` : ''}`;
  };
  const backHere = link({ offset: offset || undefined });
  // An export project without a name is told apart by its place among the unnamed ones, never by its id (ADR-0023 §6);
  // the id is under "Technical details".
  const unnamed = b.projects.filter(p => !p.name);
  const nameOf = (p: (typeof b.projects)[number]) =>
    p.name ?? `Unnamed ${PROVIDER[p.provider] ?? p.provider} project${unnamed.length > 1 ? ` ${unnamed.indexOf(p) + 1}` : ''}`;
  const projectName = (id: string | null) => {
    if (!id) return null;
    const project = b.projects.find(p => p.id === id);
    return project ? nameOf(project) : 'a project of the export';
  };
  const filtered = Object.keys(filter).length > 0;
  // One main action (ADR-0023 §6), the next step: importing what is marked "Bring in", or else marking the ticked items.
  const canImport = b.progress.bringIn > 0;

  return (
    <section className={s.library} data-testid="batch">
      <Crumbs trail={[{ href: '/imports', label: 'Import' }, { href: '/imports/library', label: 'Import library' }]} />
      <h1>{name}</h1>
      <p className={s.lede} data-testid="page-purpose">
        Everything POII found in this upload, for you to read and choose what to bring in; nothing becomes part of POII until you
        import it.
      </p>
      <p className={s.meta} data-testid="batch-files">
        {b.uploads.map(u => u.fileName).join(', ')} · brought in {formatTime(b.createdAt)}{' '}
        <span className={`tag ${b.status === 'ready' ? 'ok' : ''}`.trim()} data-code={b.status} title={codeTitle(importBatchStatusTerms, b.status)}>
          {labelOf(importBatchStatusTerms, b.status)}
        </span>
      </p>

      {b.status === 'reading' && b.readJobId ? (
        <div className={s.panel}>
          <JobWatcher jobId={b.readJobId} label="Reading the export" checkHref={here} />
          <p className="hint">Nothing is imported while it is read. You can leave this page; reading goes on.</p>
        </div>
      ) : null}
      {b.status === 'failed' ? (
        <p className="notice danger" role="status" data-testid="batch-failed">
          POII could not read this upload{b.error ? `: ${b.error}` : '.'} Nothing was imported, and the file is kept as it arrived. Check
          that it is a ChatGPT or Claude export, or documents (PDF, Word, Excel, PowerPoint, Markdown or text files), then{' '}
          <a href="/imports/library/new">bring it in again</a>.
        </p>
      ) : null}

      {first(sp.changed) ? <p className="notice ok" role="status">Marked {first(sp.changed)} {first(sp.changed) === '1' ? 'item' : 'items'}.</p> : null}
      {first(sp.reviewed) === 'all' ? <p className="notice ok" role="status">You reviewed every imported item of this upload.</p> : null}
      {first(sp.accepted) ? (
        <p className="notice ok" role="status" data-testid="projects-accepted">
          {first(sp.accepted) === '1' ? 'The export project is' : `${first(sp.accepted)} export projects are`} now in Files and folders
          {Number(first(sp.made) ?? 0) ? ` (${first(sp.made)} new)` : ''}. {first(sp.filed) ?? '0'} {first(sp.filed) === '1' ? 'source was' : 'sources were'} filed
          there by rule; more from the same projects will follow when they are imported.
        </p>
      ) : null}
      {importJob?.ok ? (
        importJob.data.status === 'succeeded' ? (
          <p className="notice ok" role="status" data-testid="import-result">
            Imported {String(importJob.data.result?.imported ?? 0)}
            {Number(importJob.data.result?.unchanged ?? 0) ? `, of which ${String(importJob.data.result?.unchanged)} were already in POII and changed nothing` : ''}
            {Number(importJob.data.result?.failed ?? 0) ? `. ${String(importJob.data.result?.failed)} could not be imported; see below` : ''}.
          </p>
        ) : importJob.data.status === 'failed' || importJob.data.status === 'cancelled' ? (
          <p className="notice danger" role="status" data-testid="import-stopped" data-code={importJob.data.status}>
            The import {importJob.data.status === 'cancelled' ? 'was stopped' : 'stopped before it finished'}
            {importJob.data.error?.message ? `: ${importJob.data.error.message}` : '.'} What it had imported stays imported. Press
            “Import the chosen items” to go on with the rest.
          </p>
        ) : (
          <div className={s.panel}>
            <JobWatcher jobId={importJob.data.id} label="Importing" checkHref={backHere} />
          </div>
        )
      ) : null}

      {b.status === 'ready' ? (
        <>
          {/* One sentence, its figures in the words (ADR-0023 §6); with nothing chosen or imported yet it also says what to
              do next, in place of a card that would hold only that. */}
          <p className={s.summary} data-testid="batch-summary">
            {uploadSummary(b.counts, b.progress)}
            {b.progress.bringIn || b.progress.imported ? null : ' Mark items “Bring in” below; then import them here.'}
          </p>

          {b.notRead.length || b.problems.length ? (
            <details className={s.panel} data-testid="not-read">
              <summary>
                What was not read ({b.notRead.reduce((n, x) => n + x.count, 0) + b.counts.unreadable})
              </summary>
              <ul className={s.notRead}>
                {b.notRead.map(n => (
                  <li key={n.kind}>
                    {n.count} {n.kind}
                    {n.examples.length ? <span className={s.meta}> (for example {n.examples.join(', ')})</span> : null}
                  </li>
                ))}
                {b.counts.unreadable ? <li>{plural(b.counts.unreadable, 'conversation', 'conversations')} that could not be read</li> : null}
              </ul>
              {b.problems.length ? (
                <ul className={s.notRead}>
                  {b.problems.map(p => (
                    <li key={p.position} className={s.meta}>
                      Item {p.position + 1}: {p.reason}
                    </li>
                  ))}
                </ul>
              ) : null}
              <p className="hint">The uploaded file is kept unchanged, so nothing is lost if POII reads more of it later.</p>
            </details>
          ) : null}

          {b.progress.bringIn || b.progress.imported ? (
            <div className={s.panel}>
              <h2>Import and review</h2>
              {b.progress.bringIn > 0 ? (
                <ActionForm action={importAction} aria-label="Import the chosen items" testId="import-form">
                  <input type="hidden" name="batchId" value={b.id} />
                  <p>
                    {b.progress.bringIn} {b.progress.bringIn === 1 ? 'item is' : 'items are'} marked “Bring in”. Items already imported are not
                    imported again.
                  </p>
                  <label>
                    <input type="checkbox" name="neverSendToAi" /> Never send these to AI
                  </label>
                  <SubmitButton>Import the chosen items</SubmitButton>
                </ActionForm>
              ) : (
                <p className="hint">Mark items “Bring in” below; then import them here.</p>
              )}
              {b.progress.imported > 0 ? (
                <p>
                  <a className="button secondary" href={`${here}/review`} data-testid="start-review">
                    {b.progress.reviewed ? 'Continue reviewing' : 'Start reviewing'} ({b.progress.reviewed} of {b.progress.imported} reviewed)
                  </a>
                </p>
              ) : null}
              {canRun && broughtIn > 0 ? (
                <OrganiseLink
                  to={{ from: { kind: 'import_batch', id: b.id } }}
                  pending={pending?.ok ? { counts: pending.data, place: { kind: 'import_batch' } } : null}
                  testId="batch-organise"
                >
                  {`Suggest labels and folders for the ${broughtIn === 1 ? '1 source' : `${broughtIn} sources`} brought in`}
                </OrganiseLink>
              ) : null}
            </div>
          ) : null}

          {b.projects.length ? (
            <div className={s.panel} id="export-projects" data-testid="export-projects">
              <h2>Projects in this export</h2>
              <p className="hint">
                ChatGPT and Claude keep conversations in projects. Each can become a project in Files and folders: its conversations are
                filed there by a rule, now and whenever more of them are imported. Undoing the rule (on the Rules page) takes them out again;
                the sources themselves never change.
              </p>
              <ActionForm action={acceptProjectsAction} aria-label="Bring export projects into Files and folders" testId="accept-projects-form">
                <input type="hidden" name="batchId" value={b.id} />
                <ul className={s.exportProjects}>
                  {b.projects.map(p => (
                    <li key={`${p.provider}:${p.id}`} data-testid="export-project" data-export-project={p.id}>
                      {p.poiiProject ? (
                        <p>
                          <strong>{nameOf(p)}</strong>
                          <span className={s.meta}>
                            {' '}
                            · {PROVIDER[p.provider] ?? p.provider} · {p.itemCount} {p.itemCount === 1 ? 'item' : 'items'}
                          </span>
                          <br />
                          In Files and folders as <a href={filesHref({ project: p.poiiProject.id })}>{p.poiiProject.name}</a>
                        </p>
                      ) : (
                        <>
                          <label>
                            <input type="checkbox" name="accept" value={p.id} />{' '}
                            <strong>{nameOf(p)}</strong>
                            <span className={s.meta}>
                              {' '}
                              · {PROVIDER[p.provider] ?? p.provider} · {p.itemCount} {p.itemCount === 1 ? 'item' : 'items'}
                            </span>
                          </label>
                          <label className={s.into}>
                            Into
                            <select name={`into:${p.id}`} defaultValue="">
                              <option value="">a project of the same name (new if there is none)</option>
                              {(poiiProjects?.ok ? poiiProjects.data : []).map(project => (
                                <option key={project.id} value={project.id}>
                                  {project.name}
                                </option>
                              ))}
                            </select>
                          </label>
                        </>
                      )}
                    </li>
                  ))}
                </ul>
                {waiting.length ? <SubmitButton className="secondary">Bring the ticked projects into Files and folders</SubmitButton> : null}
              </ActionForm>
            </div>
          ) : null}

          <form method="get" action={here} className={`${s.panel} ${s.filters}`} aria-label="Filter the items">
            <label>
              Words
              <input name="q" defaultValue={filter.q ?? ''} maxLength={200} />
            </label>
            <label>
              Project
              <select name="project" defaultValue={filter.project ?? ''}>
                <option value="">Any</option>
                <option value="none">Not in a project</option>
                {b.projects.map(p => (
                  <option key={p.id} value={p.id}>
                    {nameOf(p)} ({p.itemCount})
                  </option>
                ))}
              </select>
            </label>
            <label>
              Started from
              <input type="date" name="from" defaultValue={filter.from ?? ''} />
            </label>
            <label>
              Started until
              <input type="date" name="to" defaultValue={filter.to ?? ''} />
            </label>
            <label>
              Your choice
              <select name="decision" defaultValue={filter.decision ?? ''}>
                <option value="">Any</option>
                {Object.entries(importDecisionTerms).map(([code, t]) => (
                  <option key={code} value={code}>{t.label}</option>
                ))}
              </select>
            </label>
            <label>
              Compared with POII
              <select name="state" defaultValue={filter.state ?? ''}>
                <option value="">Any</option>
                {Object.entries(importStateTerms).map(([code, t]) => (
                  <option key={code} value={code}>{t.label}</option>
                ))}
              </select>
            </label>
            <label>
              Kind
              <select name="kind" defaultValue={filter.kind ?? ''}>
                <option value="">Any</option>
                <option value="conversation">Conversations</option>
                <option value="document">Documents</option>
              </select>
            </label>
            <button type="submit" className="secondary">Show</button>
          </form>

          {list.ok ? (
            <ActionForm action={decideAction} aria-label="Choose what to bring in" testId="decide-form">
              <input type="hidden" name="batchId" value={b.id} />
              <input type="hidden" name="back" value={backHere} />
              {Object.entries(filter).map(([k, v]) => (
                <input key={k} type="hidden" name={`f_${k}`} value={v} />
              ))}
              {list.data.total === 0 ? (
                <p className={s.meta} data-testid="item-count">
                  {filtered ? (
                    <>
                      Nothing in this upload matches these filters. <a href={here}>Show every item</a>
                    </>
                  ) : (
                    <>
                      POII found no conversation or document to read in this upload. “What was not read” above says what it held;{' '}
                      <a href="/imports/library/new">bring in another export or files</a>.
                    </>
                  )}
                </p>
              ) : (
                <p className={s.meta} data-testid="item-count">
                  {filtered ? `${list.data.total} ${list.data.total === 1 ? 'item matches' : 'items match'}` : plural(list.data.total, 'item', 'items')}
                  {list.data.total > PAGE ? ` · showing ${offset + 1} to ${Math.min(offset + PAGE, list.data.total)}` : ''}
                </p>
              )}
              <div className={s.bulk}>
                <span>Ticked items:</span>
                <SubmitButton className={canImport ? 'secondary' : undefined} name="do" value="selected:bring_in">Bring in</SubmitButton>
                <SubmitButton className="secondary" name="do" value="selected:skip">Skip</SubmitButton>
                <SubmitButton className="secondary" name="do" value="selected:later">Later</SubmitButton>
              </div>
              <div className={s.bulk}>
                <span>All {list.data.total} matching:</span>
                <SubmitButton className="secondary" name="do" value="all:bring_in">Bring in all</SubmitButton>
                <SubmitButton className="secondary" name="do" value="all:skip">Skip all</SubmitButton>
                <SubmitButton className="secondary" name="do" value="all:later">Later for all</SubmitButton>
              </div>
              <ul className={s.items} data-testid="items">
                {list.data.items.map(item => (
                  <li key={item.id} className={s.item} data-testid="item" data-decision={item.decision}>
                    <input type="checkbox" name="itemId" value={item.id} aria-label={`Tick ${item.title}`} />
                    <div>
                      <a className={s.itemTitle} href={`${here}/items/${item.id}`}>{item.title}</a>
                      {/* After the title: the project and the date, then its size. What it is, is a tag (ADR-0023 §6). */}
                      <p className={s.meta}>
                        {item.projectId ? `${projectName(item.projectId)} · ` : ''}
                        {item.kind === 'conversation'
                          ? `${day(item.createdAt)} · ${plural(item.messageCount ?? 0, 'message', 'messages')}`
                          : item.fileName ?? 'A file without a name'}{' '}
                        · {chars(item.charLength)}
                      </p>
                    </div>
                    {item.preview ? <p className={s.preview}>{item.preview}</p> : null}
                    <p className={s.tags}>
                      <span className="tag" data-code={item.kind} title={codeTitle(importItemKindTerms, item.kind)} data-testid="item-kind">
                        {labelOf(importItemKindTerms, item.kind)}
                      </span>
                      <span className="tag" data-code={item.existingState} title={codeTitle(importStateTerms, item.existingState)}>
                        {labelOf(importStateTerms, item.existingState)}
                      </span>
                      <span className="tag" data-code={item.decision} title={codeTitle(importDecisionTerms, item.decision)} data-testid="item-decision">
                        {labelOf(importDecisionTerms, item.decision)}
                      </span>
                      {item.importStatus !== 'not_imported' ? (
                        <span className="tag" data-code={item.importStatus} title={codeTitle(importItemStatusTerms, item.importStatus)}>
                          {labelOf(importItemStatusTerms, item.importStatus)}
                          {item.importOutcome ? `: ${labelOf(importOutcomeTerms, item.importOutcome)}` : ''}
                        </span>
                      ) : null}
                      {item.sourceId ? <a href={`/sources/${item.sourceId}/read`}>Read it in POII</a> : null}
                      {item.importError ? <span className={s.meta}>{item.importError}</span> : null}
                    </p>
                  </li>
                ))}
              </ul>
            </ActionForm>
          ) : (
            <ProblemNotice problem={list.problem} title="The items could not be loaded." />
          )}
          {list.ok && list.data.total > PAGE ? (
            <nav className={s.pager} aria-label="Pages of items">
              {offset > 0 ? <a href={link({ offset: Math.max(0, offset - PAGE) || undefined })}>Previous {PAGE}</a> : <span />}
              {offset + PAGE < list.data.total ? <a href={link({ offset: offset + PAGE })}>Next {PAGE}</a> : <span />}
            </nav>
          ) : null}
        </>
      ) : null}
      <TechnicalDetails
        testId="batch-technical"
        rows={[
          ['Import batch id', b.id],
          ['Status', b.status],
          ...b.uploads.map((u, i): [string, string] => [
            `File ${i + 1}`,
            `${u.fileName} · ${formatBytes(u.byteLength)} · SHA-256 ${u.sha256} · upload ${u.uploadId}`,
          ]),
          ...b.projects.map((p, i): [string, string] => [`Export project ${i + 1}`, `${nameOf(p)} · ${p.provider} · ${p.id}`]),
          ...(list.ok
            ? list.data.items.map((item, i): [string, string] => [
                `Item ${offset + i + 1}`,
                [item.title, `id ${item.id}`, item.originKey ? `origin ${item.originKey}` : '', item.sourceId ? `source ${item.sourceId}` : ''].filter(Boolean).join(' · '),
              ])
            : []),
        ]}
      />
    </section>
  );
}
