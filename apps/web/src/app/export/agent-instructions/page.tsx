// #19 Export the current decisions as AGENTS.md / CLAUDE.md for a coding agent in another repository.
import type { Metadata } from 'next';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { ProblemNotice } from '@/components/ProblemNotice';
import { TechnicalDetails } from '@/components/TechnicalDetails';
import rows from '@/components/PlainRows.module.css';
import { apiRaw, apiTry } from '@/lib/api';
import { agentFileApiPath, agentFileHref, byteLabel, isAgentInstructionsRun } from '@/lib/agent-instructions';
import { formatTime } from '@/lib/format';
import { codeTitle, labelOf, packSourceReasonTerms, recordKindTerms } from '@/lib/labels';
import { first, type SearchParams } from '@/lib/notices';
import styles from '../export.module.css';
import { createAgentInstructionsAction } from './actions';
import { Crumbs } from '@/components/Crumbs';

export const metadata: Metadata = { title: 'Export agent instructions' };

/** The generated AGENTS.md text, or null when it cannot be read. */
async function agentsText(exportRunId: string): Promise<string | null> {
  try {
    const reply = await apiRaw(agentFileApiPath(exportRunId, 'AGENTS.md'), { headers: { accept: 'text/markdown' } });
    return reply.ok ? await reply.text() : null;
  } catch {
    return null;
  }
}

export default async function AgentInstructionsPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  const runId = first(sp.run);
  const run = runId ? await apiTry<unknown>(`/v1/exports/${encodeURIComponent(runId)}`) : null;
  const doc = run?.ok && isAgentInstructionsRun(run.data) ? run.data : null;
  const text = doc ? await agentsText(doc.exportRunId) : null;

  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

  return (
    <section>
      <Crumbs trail={[{ href: '/export', label: 'Export' }]} />
      <h1>Export agent instructions</h1>
      <p className="lede" data-testid="page-purpose">
        Write your current decisions and requirements as <span className="mono">AGENTS.md</span> and{' '}
        <span className="mono">CLAUDE.md</span>, each with the passage it quotes, for a coding agent working in another repository.
      </p>

      {/* The card opens with its heading, as every card does (ADR-0023 §3), not with a hint's empty top margin. */}
      <ActionForm action={createAgentInstructionsAction} className={`card stack ${styles.form}`} aria-label="Agent instructions" testId="agent-instructions-form">
        <h2>Make the instruction files</h2>
        <p className="hint">
          Each decision and requirement names its record, its source and version, the exact passage it quotes, and who confirmed it.
          Replaced decisions are left out. Anything that quotes a source marked “Never send to AI” appears only as its title.
        </p>
        <p className="hint">
          The files are generated, not edited: change a decision in POII and export again. Unchanged decisions give the same
          instructions, word for word; the content hash under “Technical details” shows it.
        </p>
        <div className="row actions">
          {/* One main action (ADR-0023 §6): with an export shown below, downloading it is; otherwise making one. */}
          <SubmitButton className={doc ? 'secondary' : undefined}>Export agent instructions</SubmitButton>
        </div>
      </ActionForm>

      {run && !run.ok ? <ProblemNotice problem={run.problem} title="That export could not be loaded." /> : null}
      {run?.ok && !doc ? (
        <p className="notice">
          That export does not hold agent instructions. <a href={`/export?run=${encodeURIComponent(runId ?? '')}`}>Show it on the Export page</a>, or
          press “Export agent instructions” above to make them now.
        </p>
      ) : null}
      {doc ? (
        <div className={`card ${styles.pack}`} data-testid="agent-instructions">
          <h2>Generated {formatTime(doc.generatedAt)}</h2>
          <p>
            {plural(doc.included.length, 'decision or requirement', 'decisions and requirements')} included · {doc.withheld.length} withheld
          </p>
          <p className="row">
            {doc.files.map((f, i) => (
              <a
                key={f.name}
                className={i === 0 ? 'button' : 'button secondary'}
                href={agentFileHref(doc.exportRunId, f.name)}
                download={f.name}
                data-testid={`download-${f.name}`}
              >
                Download {f.name} ({byteLabel(f.bytes)})
              </a>
            ))}
          </p>
          <h3>Withheld ({doc.withheld.length})</h3>
          {doc.withheld.length === 0 ? (
            <p className="hint">Nothing was withheld.</p>
          ) : (
            <>
              <p className="hint">The files name each of these by its title only, because it quotes a source marked “Never send to AI”.</p>
              <ul className={`${rows.rows} ${styles.entries}`} data-testid="agent-instructions-withheld">
                {doc.withheld.map(w => (
                  <li key={w.recordId} className={`${rows.row} ${styles.entry}`} data-testid="withheld-record">
                    <p className={rows.title}>
                      <a href={`/records/${w.recordId}`}>{w.title}</a>
                    </p>
                    <p className={rows.tags}>
                      <span className="tag kind" data-code={w.kind} title={codeTitle(recordKindTerms, w.kind)}>
                        {labelOf(recordKindTerms, w.kind)}
                      </span>
                      <span className="tag warn" data-code={w.reason} title={`The files give its title only. (code: ${w.reason})`}>
                        {labelOf(packSourceReasonTerms, w.reason)}
                      </span>
                    </p>
                  </li>
                ))}
              </ul>
            </>
          )}
          <h3>AGENTS.md</h3>
          {text === null ? (
            <p className="notice">
              The generated file could not be shown here. Download it with the button above, or{' '}
              <a href={`/export/agent-instructions?run=${doc.exportRunId}`}>load this page again</a>.
            </p>
          ) : (
            <pre className="snapshot" data-testid="agent-instructions-text">{text}</pre>
          )}
          <TechnicalDetails
            rows={[
              ['Export id', doc.exportRunId],
              ['Format', `${doc.format} v${doc.formatVersion}`],
              ['Content SHA-256', <span key="hash" data-testid="agent-instructions-hash">{doc.contentSha256}</span>],
              ['Withheld record ids', doc.withheld.map(w => w.recordId).join(', ')],
            ]}
          />
        </div>
      ) : null}
    </section>
  );
}
