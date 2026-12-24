import type { Metadata } from 'next';
import type { ContextPackResponse, PackCheckResponse } from '@poii/contracts';
import { lifecycleStatuses, recordKinds, reviewStates } from '@poii/contracts';
import { createContextPackAction } from '@/app/actions';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { ArrivalFocus } from '@/components/ArrivalFocus';
import { PackCheck } from '@/components/PackCheck';
import { ProblemNotice } from '@/components/ProblemNotice';
import { TechnicalDetails } from '@/components/TechnicalDetails';
import rows from '@/components/PlainRows.module.css';
import { apiTry } from '@/lib/api';
import { agentFileHref, exportKindLabel, isAgentInstructionsRun } from '@/lib/agent-instructions'; // #19
import { exportKindCode, exportRunFor, exportRunHolds, exportRunTitle, type ExportRun } from '@/lib/export-runs';
import { formatTime } from '@/lib/format';
import { currentMe } from '@/lib/me';
import { codeTitle, exportKindTerms, labelOf, lifecycleStatusTerms, packSourceReasonTerms, recordKindTerms, reviewStateTerms } from '@/lib/labels';
import { first, type SearchParams } from '@/lib/notices';
import { sharingHref } from '@/lib/share-links';
import styles from './export.module.css';

export const metadata: Metadata = { title: 'Export' };

// Not a registry (ADR-0023 §6): the page opens with one sentence and has one main action (the pack just made is
// downloaded; otherwise a pack is made). Every list leads with a title: a source's title, or what an earlier export
// holds. Why a source is in or out, and what an export is, are plain-word tags that keep their code in `data-code`;
// ids, versions, hashes and formats sit under "Technical details".

type ManifestEntry = ContextPackResponse['manifest']['included'][number];

/** What a source is called when the pack does not give its title: withheld for an AI, or the source is gone. */
function untitled(reason: string): string {
  if (reason === 'never_send_to_ai') return 'A source marked “Never send to AI” (its title is withheld)';
  if (reason === 'deleted') return 'A source that was deleted';
  return 'A source POII no longer holds';
}

/** One list of the pack's sources, each leading with its title, then why it is in or out. `linked`: the source can be opened. */
function ManifestList({ title, entries, testId, empty, linked }: { title: string; entries: ManifestEntry[]; testId: string; empty: string; linked: boolean }) {
  return (
    <>
      <h3>
        {title} ({entries.length})
      </h3>
      {entries.length === 0 ? (
        <p className="hint">{empty}</p>
      ) : (
        <ul className={rows.rows} data-testid={testId}>
          {entries.map(e => (
            <li key={`${e.sourceId}-${e.revisionId ?? ''}`} className={rows.row} data-testid="manifest-source">
              <p className={rows.title}>{e.title ? linked ? <a href={`/sources/${e.sourceId}/read`}>{e.title}</a> : e.title : untitled(e.reason)}</p>
              <p className={rows.tags}>
                <span className="tag" data-code={e.reason} title={codeTitle(packSourceReasonTerms, e.reason)}>
                  {labelOf(packSourceReasonTerms, e.reason)}
                </span>
              </p>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** The ids, versions, hashes and reason codes of every source a pack lists: what an agent or a script reads. */
function ManifestCodes({ lists }: { lists: [list: string, entries: ManifestEntry[]][] }) {
  if (!lists.some(([, entries]) => entries.length)) return null;
  return (
    <div className="table-wrap">
      <table data-testid="manifest-codes">
        <thead>
          <tr>
            <th scope="col">Source</th>
            <th scope="col">List</th>
            <th scope="col">Reason</th>
            <th scope="col">Source id</th>
            <th scope="col">Revision id</th>
            <th scope="col">Content SHA-256</th>
          </tr>
        </thead>
        <tbody>
          {lists.flatMap(([list, entries]) =>
            entries.map(e => (
              <tr key={`${list}-${e.sourceId}-${e.revisionId ?? ''}`}>
                <td>{e.title ?? untitled(e.reason)}</td>
                <td className="mono">{list}</td>
                <td className="mono">{e.reason}</td>
                <td className="mono">{e.sourceId}</td>
                <td className="mono">{e.revisionId ?? 'none'}</td>
                <td className="mono">{e.contentSha256 ?? 'none'}</td>
              </tr>
            )),
          )}
        </tbody>
      </table>
    </div>
  );
}

/** How many earlier exports the page lists at a time. */
const EXPORTS_SHOWN = 50;

function isPack(value: unknown): value is ContextPackResponse {
  return !!value && typeof value === 'object' && 'manifest' in value && 'markdown' in value;
}

export default async function ExportPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const runId = first(sp.run);
  const forAi = first(sp.for);
  // Earlier exports, EXPORTS_SHOWN at a time with counts only (owner's page budget); "Older exports" pages back.
  const runsFrom = Math.max(0, Math.min(100_000, Number.parseInt(first(sp.runsFrom) ?? '0', 10) || 0));
  // ADR-0027: `?check=1` asks whether the pack shown is still current. The link to it shows only while that is on.
  const checking = !!runId && first(sp.check) === '1';
  const [run, runs, me, check] = await Promise.all([
    runId ? apiTry<unknown>(`/v1/exports/${encodeURIComponent(runId)}`) : Promise.resolve(null),
    apiTry<ExportRun[]>(`/v1/exports?view=summary&limit=${EXPORTS_SHOWN}&offset=${runsFrom}`),
    currentMe(),
    checking ? apiTry<PackCheckResponse>(`/v1/exports/${encodeURIComponent(runId)}/still-current`) : Promise.resolve(null),
  ]);
  // Share links (ADR-0016 slice 2): a stored context pack can be shared, by the owner.
  const canShare = me?.allowed?.includes('share') ?? false;
  const pack = run?.ok && isPack(run.data) ? run.data : null;

  return (
    <section>
      <h1>Export a context pack</h1>
      <p className="lede" data-testid="page-purpose">
        Make a context pack: your records, each with the passage it quotes, in a file for a colleague or an AI to read.
      </p>

      {run && !run.ok ? <ProblemNotice problem={run.problem} title="That export could not be loaded." /> : null}
      {pack ? (
        <div className="card" data-testid="manifest">
          {/* The pack just made: with JavaScript its heading takes focus, so the next Tab reaches the downloads. */}
          <h2 id="pack-generated" tabIndex={-1}>
            Pack generated {formatTime(pack.manifest.generatedAt)}
          </h2>
          <ArrivalFocus target="pack-generated" />
          <p>
            For <strong>{pack.manifest.destination === 'ai' ? 'an AI' : 'a person'}</strong> · {pack.manifest.recordCount}{' '}
            {pack.manifest.recordCount === 1 ? 'record' : 'records'}
          </p>
          <p className="row">
            <a className="button" href={`/export/${pack.exportRunId}/markdown`} download data-testid="download-markdown">
              Download Markdown
            </a>
            <a className="button secondary" href={`/export/${pack.exportRunId}/json`} download data-testid="download-json">
              Download JSON
            </a>
            {canShare ? (
              <a className="button secondary" href={sharingHref({ kind: 'context_pack', targetId: pack.exportRunId })} data-testid="share-item">
                Share…
              </a>
            ) : null}
          </p>
          {check?.ok ? (
            <PackCheck answer={check.data} />
          ) : check ? (
            <ProblemNotice problem={check.problem} title="The pack could not be checked." />
          ) : me?.packCheck ? (
            <p>
              <a href={`/export?run=${pack.exportRunId}&check=1#pack-check`} data-testid="pack-check-link">
                Is this pack still current?
              </a>
            </p>
          ) : null}
          <ManifestList title="Included" entries={pack.manifest.included} testId="manifest-included" empty="No sources were included." linked />
          <ManifestList title="Left out" entries={pack.manifest.excluded} testId="manifest-excluded" empty="Nothing was left out." linked />
          <ManifestList
            title="Could not be included"
            entries={pack.manifest.unavailable}
            testId="manifest-unavailable"
            empty="Nothing was missing."
            linked={false}
          />
          <details>
            <summary className={`fold ${styles.summary}`}>Preview the Markdown</summary>
            <pre className="snapshot">{pack.markdown}</pre>
          </details>
          <TechnicalDetails
            testId="pack-technical"
            rows={[
              ['Export id', pack.exportRunId],
              ['Format', `${pack.manifest.format} v${pack.manifest.formatVersion}`],
              ['Destination', pack.manifest.destination],
            ]}
          >
            <ManifestCodes lists={[['included', pack.manifest.included], ['excluded', pack.manifest.excluded], ['unavailable', pack.manifest.unavailable]]} />
          </TechnicalDetails>
        </div>
      ) : null}
      {run?.ok && isAgentInstructionsRun(run.data) ? ( // #19
        <p className="notice">
          That export holds agent instructions, not a context pack. <a href={`/export/agent-instructions?run=${run.data.exportRunId}`}>Show it</a>.
        </p>
      ) : run?.ok && !pack ? (
        <p className="notice">
          That export is a backup, not a context pack. <a href="/backup#backups">Download it on the Backup page</a>.
        </p>
      ) : null}

      {/* `?for=ai`: "Make an updated pack" on a record's page ("Do your AI tools know?") opens this set for an AI. */}
      {/* Every section is a card with its heading inside, as its first line (ADR-0023 §3). */}
      <ActionForm action={createContextPackAction} className="card stack" aria-label="Context pack" testId="export-form">
        <h2 id="new-pack">New pack</h2>
        <p className="hint">
          The pack comes as Markdown, for people and agents, and as JSON, for programs. It lists every source it included, left out
          or could not include, with the reason.
        </p>
        <fieldset>
          <legend>Destination</legend>
          <label className="check">
            <input type="radio" name="destination" value="person" defaultChecked={forAi !== 'ai'} /> A person
          </label>
          <label className="check">
            <input type="radio" name="destination" value="ai" defaultChecked={forAi === 'ai'} /> An AI (leaves out every source marked &quot;Never send to AI&quot; and the records quoting it)
          </label>
        </fieldset>
        <fieldset>
          <legend>Kinds of record (none ticked = all)</legend>
          <div className="checks">
            {recordKinds.map(k => (
              <label key={k} className="check">
                <input type="checkbox" name="kinds" value={k} /> {labelOf(recordKindTerms, k)}
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset>
          <legend>Review</legend>
          <div className="checks">
            {reviewStates.map(s => (
              <label key={s} className="check">
                <input type="checkbox" name="reviewStates" value={s} defaultChecked={s === 'confirmed'} /> {labelOf(reviewStateTerms, s)}
              </label>
            ))}
          </div>
          <p className="hint">
            Confirmed only by default. If you include records awaiting review, the pack still marks each one as not confirmed, so an
            agent can tell them apart.
          </p>
        </fieldset>
        <fieldset>
          <legend>Stages (none ticked = all)</legend>
          <div className="checks">
            {lifecycleStatuses.map(s => (
              <label key={s} className="check">
                <input type="checkbox" name="lifecycleStatuses" value={s} /> {labelOf(lifecycleStatusTerms, s)}
              </label>
            ))}
          </div>
        </fieldset>
        <label className="check">
          <input type="checkbox" name="includeExcerpts" defaultChecked /> Include the quoted passages
        </label>
        {me?.handOver ? (
          <label className="check">
            <input type="checkbox" name="handOver" /> Open with a hand-over outline: what was meant, decided, exists, was checked, is missing
          </label>
        ) : null}
        <label htmlFor="pack-title">Title (optional)</label>
        <input id="pack-title" name="title" maxLength={200} />
        <div className="row actions">
          {/* One main action (ADR-0023 §6): with a pack just made above, downloading it is; otherwise making one. */}
          <SubmitButton className={pack ? 'secondary' : undefined}>Generate pack</SubmitButton>
        </div>
      </ActionForm>

      {/* #19 agent instructions export */}
      <div className="card" data-testid="agent-instructions-link">
        <h2>Agent instructions</h2>
        <p>
          The current decisions as <span className="mono">AGENTS.md</span> and <span className="mono">CLAUDE.md</span>, with citations, for a
          coding agent in another repository.
        </p>
        <p className="row">
          <a className="button secondary" href="/export/agent-instructions">
            Export agent instructions
          </a>
        </p>
      </div>

      <div className="card" id="previous-exports">
        <h2>Previous exports</h2>
        {runs.ok && (runsFrom > 0 || runs.data.length >= EXPORTS_SHOWN) ? (
          <p className="hint" data-testid="export-runs-page">
            Exports {runsFrom + 1} to {runsFrom + runs.data.length}, newest first.{' '}
            {runsFrom > 0 ? <a href={`/export?runsFrom=${Math.max(0, runsFrom - EXPORTS_SHOWN)}#previous-exports`}>Newer exports</a> : null}
            {runsFrom > 0 && runs.data.length >= EXPORTS_SHOWN ? ' · ' : null}
            {runs.data.length >= EXPORTS_SHOWN ? <a href={`/export?runsFrom=${runsFrom + EXPORTS_SHOWN}#previous-exports`}>Older exports</a> : null}
          </p>
        ) : null}
        {!runs.ok ? (
          <ProblemNotice problem={runs.problem} title="Previous exports could not be loaded." />
        ) : runs.data.length === 0 ? (
          <p className={rows.empty} data-testid="no-exports">
            No exports yet. To make the first one, choose who it is for under <a href="#new-pack">New pack</a> and press “Generate pack”.
          </p>
        ) : (
          <ul className={rows.rows} data-testid="export-runs">
            {runs.data.map(r => {
              const code = exportKindCode(r);
              const title = exportRunTitle(r);
              const whoFor = exportRunFor(r);
              const holds = exportRunHolds(r);
              const about = <span className="visually-hidden">: {title}, {formatTime(r.createdAt)}</span>;
              return (
                <li key={r.id} className={rows.row} data-testid="export-run" data-export-id={r.id}>
                  <p className={rows.title}>{title}</p>
                  <p className={rows.meta}>
                    {formatTime(r.createdAt)}
                    {whoFor ? ` · ${whoFor}` : ''}
                    {holds ? ` · ${holds}` : ''}
                  </p>
                  <p className={rows.tags}>
                    <span className="tag" data-code={code} title={codeTitle(exportKindTerms, code)}>
                      {labelOf(exportKindTerms, code)}
                    </span>
                  </p>
                  <p className={rows.actions}>
                    {code === 'agent_instructions' ? ( // #19
                      <>
                        <a href={`/export/agent-instructions?run=${r.id}`}>Show{about}</a>
                        <a href={agentFileHref(r.id, 'AGENTS.md')} download="AGENTS.md">AGENTS.md{about}</a>
                        <a href={agentFileHref(r.id, 'CLAUDE.md')} download="CLAUDE.md">CLAUDE.md{about}</a>
                      </>
                    ) : r.kind === 'context_pack' ? (
                      <>
                        <a href={`/export?run=${r.id}`}>Show what is in it{about}</a>
                        <a href={`/export/${r.id}/markdown`} download>Markdown{about}</a>
                        <a href={`/export/${r.id}/json`} download>JSON{about}</a>
                        {canShare ? <a href={sharingHref({ kind: 'context_pack', targetId: r.id })}>Share{about}</a> : null}
                      </>
                    ) : r.formatVersion >= 2 ? (
                      // A backup in the current format is one compressed file of any size: the Backup page downloads it.
                      <a href="/backup#backups">Download it on the Backup page{about}</a>
                    ) : (
                      <a href={`/export/${r.id}/json`} download>Backup JSON{about}</a>
                    )}
                  </p>
                  <TechnicalDetails
                    testId="export-run-technical"
                    rows={[
                      ['Export id', r.id],
                      ['Kind and format version', exportKindLabel(r)],
                      ['Content SHA-256', r.contentSha256],
                    ]}
                  />
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
