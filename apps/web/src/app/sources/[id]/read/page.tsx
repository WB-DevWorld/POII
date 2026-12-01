import type { Metadata } from 'next';
import type { ReadingBlock, ReadingMark, ReadingView, RecordDetail } from '@poii/contracts';
import { PageNotice } from '@/components/PageNotice';
import { ProblemNotice } from '@/components/ProblemNotice';
import { apiTry } from '@/lib/api';
import { formatTime } from '@/lib/format';
import { anchorResultTerms, codeTitle, labelOf, markStateTerms, recordKindTerms, statedRoleTerms, statementModeTerms } from '@/lib/labels';
import { first, type SearchParams } from '@/lib/notices';
import { BLOCKS_PER_PAGE, idParam, markStateOf, pageCount, pageOf, pageParam, piecesOf, primaryMark, type MarkState } from '@/lib/reading';
import s from './reading.module.css';

// The reading view (ADR-0015 §3): a source read as a conversation or an article, with every record that quotes
// it marked where the passage sits. Everything is rendered on the server from the raw revision text, so it works
// without JavaScript, and nothing from the source is ever rendered as HTML.

export const metadata: Metadata = { title: 'Read' };

type Params = Promise<{ id: string }>;

/** A small sign next to each mark's kind, so its state never depends on colour alone. */
const STATE_SIGN: Record<MarkState, string> = { candidate: '○', confirmed: '✓', replaced: '↷', rejected: '✕' };

function speakerLabel(view: ReadingView, block: Extract<ReadingBlock, { type: 'message' }>): string {
  if (view.layout.format === 'claude_code_hook') return block.role === 'user' ? 'Prompt typed in Claude Code' : 'Claude Code';
  return block.speaker;
}

export default async function ReadPage({ params, searchParams }: { params: Params; searchParams: SearchParams }) {
  const { id } = await params;
  const sp = await searchParams;
  const revisionId = idParam(sp.revision);
  const markId = idParam(sp.mark);
  const reading = await apiTry<ReadingView>(
    `/v1/sources/${encodeURIComponent(id)}/reading${revisionId ? `?revisionId=${encodeURIComponent(revisionId)}` : ''}`,
  );

  if (!reading.ok) {
    const gone = reading.problem.status === 404;
    return (
      <section>
        <h1>Read</h1>
        {gone ? (
          <p className="notice warn" role="status">
            This source or this version of it is not available. It may have been deleted.
          </p>
        ) : (
          <ProblemNotice problem={reading.problem} title="The source could not be loaded for reading." />
        )}
        <p>
          <a href="/sources">Back to sources</a>
        </p>
      </section>
    );
  }

  const view = reading.data;
  const text = view.revision.contentText;
  const base = `/sources/${encodeURIComponent(view.source.id)}/read`;
  const href = (q: { mark?: string; page?: number }) => {
    const query = new URLSearchParams();
    if (!view.revision.isCurrent) query.set('revision', view.revision.id);
    if (q.mark) query.set('mark', q.mark);
    if (q.page && q.page > 1) query.set('page', String(q.page));
    const qs = query.toString();
    return `${base}${qs ? `?${qs}` : ''}${q.mark ? `#mark-${q.mark}` : ''}`;
  };

  const byId = new Map<string, ReadingMark>(view.marks.map(m => [m.evidenceId, m]));
  const selected = markId ? byId.get(markId) : undefined;
  const blocks = view.layout.blocks;
  const pages = pageCount(blocks);
  const page = selected ? pageOf(blocks, selected.startChar) : pageParam(first(sp.page), pages);
  const shown = blocks.slice((page - 1) * BLOCKS_PER_PAGE, page * BLOCKS_PER_PAGE);
  const detail = selected ? await apiTry<RecordDetail>(`/v1/records/${encodeURIComponent(selected.recordId)}`) : null;
  const messageCount = blocks.filter(b => b.type === 'message').length;
  const waiting = view.marks.filter(m => m.record.reviewState === 'candidate').length;

  /** Marks start where their first piece is drawn; that piece carries the mark's label and anchor. */
  const started = new Set<string>();

  function renderRange(range: [number, number], key: string) {
    return piecesOf(range, view.marks).map((piece, i) => {
      const slice = text.slice(piece.start, piece.end);
      const primary = primaryMark(piece.marks, byId);
      if (!primary) return <span key={`${key}-${i}`}>{slice}</span>;
      const state = markStateOf(primary.record);
      const kind = primary.record.kind;
      // Every mark gets its label on the first piece where it is seen, overlapping marks included.
      const starting = piece.marks.filter(m => !started.has(m)).map(m => byId.get(m)!).filter(Boolean);
      for (const m of starting) started.add(m.evidenceId);
      const classes = [s.mark, s[`kind_${kind}`], s[`state_${state}`]];
      if (piece.marks.length > 1) classes.push(s.overlap);
      if (selected && piece.marks.includes(selected.evidenceId)) classes.push(s.selected);
      return (
        <mark
          key={`${key}-${i}`}
          className={classes.join(' ')}
          data-evidence={primary.evidenceId}
          data-kind={kind}
          data-state={state}
          data-marks={piece.marks.length}
        >
          {starting.map(m => {
            const mState = markStateOf(m.record);
            return (
              <a
                key={m.evidenceId}
                id={`mark-${m.evidenceId}`}
                className={`${s.tag} ${s[`kind_${m.record.kind}`]}`}
                href={href({ mark: m.evidenceId })}
                aria-label={`${labelOf(recordKindTerms, m.record.kind)}, ${labelOf(markStateTerms, mState).toLowerCase()}: ${m.record.title}`}
                data-testid="mark-tag"
                data-evidence={m.evidenceId}
              >
                <span aria-hidden="true">{STATE_SIGN[mState]}</span> {labelOf(recordKindTerms, m.record.kind)}
              </a>
            );
          })}
          {slice}
        </mark>
      );
    });
  }

  function renderLines(block: ReadingBlock, key: string) {
    return block.ranges.map((range, i) => (
      <span key={`${key}-l${i}`} className={s.line}>
        {renderRange(range, `${key}-l${i}`)}
        {i + 1 < block.ranges.length ? '\n' : null}
      </span>
    ));
  }

  function renderBlock(block: ReadingBlock, i: number) {
    const key = `b${(page - 1) * BLOCKS_PER_PAGE + i}`;
    switch (block.type) {
      case 'message':
        return (
          <section key={key} className={`${s.message} ${block.role === 'assistant' ? s.assistant : s.person}`} data-testid="message" data-role={block.role}>
            <header className={s.messageHead}>
              <span className={s.speaker}>{speakerLabel(view, block)}</span>
              <span className={s.when}>{block.at ? formatTime(block.at) : 'time not recorded'}</span>
            </header>
            <div className={s.flow}>{renderLines(block, key)}</div>
          </section>
        );
      case 'heading': {
        const Tag = `h${Math.min(6, block.level + 1)}` as 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
        return <Tag key={key} className={s.heading}>{renderLines(block, key)}</Tag>;
      }
      case 'note':
        return <p key={key} className={`${s.flow} ${s.note}`}>{renderLines(block, key)}</p>;
      default:
        return <p key={key} className={`${s.flow} ${s.paragraph}`}>{renderLines(block, key)}</p>;
    }
  }

  const position = selected ? view.marks.indexOf(selected) : -1;
  const previous = position > 0 ? view.marks[position - 1] : undefined;
  const next = position >= 0 && position + 1 < view.marks.length ? view.marks[position + 1] : undefined;
  const alsoHere = selected
    ? view.marks.filter(m => m !== selected && m.startChar < selected.endChar && m.endChar > selected.startChar)
    : [];

  return (
    <div className={s.reader} data-testid="reader">
      <header className={s.head}>
        <p className={s.crumbs}>
          <a href="/sources">Sources</a> <span aria-hidden="true">›</span>{' '}
          <a href={`/sources/${encodeURIComponent(view.source.id)}`}>Details of this source</a>
        </p>
        <h1>{view.source.title}</h1>
        <p className={s.meta} data-testid="reader-summary">
          {view.layout.kind === 'conversation' ? `Conversation · ${messageCount} messages` : 'Document'} · Version {view.revision.revisionNo}
          {view.revision.isCurrent ? '' : ' (an earlier version)'} · {view.marks.length} marked {view.marks.length === 1 ? 'passage' : 'passages'}
          {waiting ? ` · ${waiting} waiting for review` : ''}
          {view.source.aiAllowed ? '' : ' · Never sent to AI'}
        </p>
        <PageNotice notice={sp.notice} />
        {view.revision.isCurrent ? null : (
          <p className="notice warn" role="status">
            You are reading version {view.revision.revisionNo}. <a href={base}>Read the newest version</a>
          </p>
        )}
      </header>

      <div className={s.layout}>
        <article className={s.text} aria-label="Source text" data-testid="reading-text" data-kind={view.layout.kind}>
          {shown.length ? shown.map(renderBlock) : <p className="hint">This version has no text to show.</p>}
          {pages > 1 ? (
            <nav className={s.pager} aria-label="Pages of this source">
              {page > 1 ? <a href={href({ page: page - 1 })}>Previous page</a> : <span />}
              <span>
                Page {page} of {pages}
              </span>
              {page < pages ? <a href={href({ page: page + 1 })}>Next page</a> : <span />}
            </nav>
          ) : null}
        </article>

        <aside className={s.rail} aria-label="Marked passages">
          {selected ? (
            <section className={s.card} id="mark-card" data-testid="mark-card" aria-labelledby="mark-card-title">
              <p className={s.cardKind}>
                <span aria-hidden="true">{STATE_SIGN[markStateOf(selected.record)]}</span>{' '}
                <span data-code={selected.record.kind} title={codeTitle(recordKindTerms, selected.record.kind)}>
                  {labelOf(recordKindTerms, selected.record.kind)}
                </span>{' '}
                ·{' '}
                <span data-code={markStateOf(selected.record)} title={codeTitle(markStateTerms, markStateOf(selected.record))} data-testid="mark-state">
                  {labelOf(markStateTerms, markStateOf(selected.record))}
                </span>
              </p>
              <h2 id="mark-card-title" className={s.cardTitle}>{selected.record.title}</h2>
              <blockquote className={s.quote}>{text.slice(selected.startChar, selected.endChar)}</blockquote>
              {selected.anchorResult !== 'exact' ? (
                <p className="notice warn" data-code={selected.anchorResult}>
                  {labelOf(anchorResultTerms, selected.anchorResult)}.{' '}
                  {selected.anchorResult === 'moved'
                    ? 'The source changed and this passage was found again at a new place.'
                    : 'This passage is not in the newest version of the source.'}
                </p>
              ) : null}
              <dl className={s.facts}>
                <dt>Who said it</dt>
                <dd>
                  {selected.record.statedByDisplayName ?? labelOf(statedRoleTerms, selected.record.statedRole)} ·{' '}
                  {labelOf(statementModeTerms, selected.record.statementMode).toLowerCase()}
                </dd>
                <dt>Confirmed by</dt>
                <dd data-testid="mark-confirmed-by">
                  {detail?.ok && detail.data.approvals.length
                    ? detail.data.approvals.map(a => `${a.approvedByDisplayName}, ${formatTime(a.approvedAt)}`).join('; ')
                    : 'Not confirmed yet'}
                </dd>
                {detail?.ok && detail.data.supersedes ? (
                  <>
                    <dt>Replaces</dt>
                    <dd>
                      <a href={`/records/${detail.data.supersedes.id}`}>{detail.data.supersedes.title}</a>
                    </dd>
                  </>
                ) : null}
                {detail?.ok && detail.data.supersededBy.length ? (
                  <>
                    <dt>Replaced by</dt>
                    <dd>
                      <a href={`/records/${detail.data.supersededBy[0]!.id}`}>{detail.data.supersededBy[0]!.title}</a>
                    </dd>
                    <dt>Current decision on this</dt>
                    <dd data-testid="mark-current">
                      <a href={`/records/${detail.data.supersededBy[detail.data.supersededBy.length - 1]!.id}`}>
                        {detail.data.supersededBy[detail.data.supersededBy.length - 1]!.title}
                      </a>
                    </dd>
                  </>
                ) : selected.record.supersededByReviewState === 'candidate' ? (
                  <>
                    <dt>Replacement</dt>
                    <dd>A replacement is waiting for review; until it is confirmed, this one still counts.</dd>
                  </>
                ) : null}
              </dl>
              {alsoHere.length ? (
                <div className={s.also}>
                  <p>Also marked on this passage:</p>
                  <ul>
                    {alsoHere.map(m => (
                      <li key={m.evidenceId}>
                        <a href={href({ mark: m.evidenceId })}>
                          {labelOf(recordKindTerms, m.record.kind)}: {m.record.title}
                        </a>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              <p className={s.cardLinks}>
                <a href={`/records/${selected.recordId}`} data-testid="mark-open-record">Open the full record</a>
              </p>
              <nav className={s.cardNav} aria-label="Move between marks">
                {previous ? <a href={href({ mark: previous.evidenceId })} rel="prev">Previous mark</a> : <span />}
                <a href={href({ page })} data-testid="mark-close">Close</a>
                {next ? <a href={href({ mark: next.evidenceId })} rel="next">Next mark</a> : <span />}
              </nav>
            </section>
          ) : null}

          <details className={s.marks} open={!selected}>
            <summary>
              {view.marks.length} marked {view.marks.length === 1 ? 'passage' : 'passages'}
            </summary>
            {view.marks.length ? (
              <ol className={s.markList} data-testid="mark-list">
                {view.marks.map(m => {
                  const state = markStateOf(m.record);
                  return (
                    <li key={m.evidenceId} className={s[`kind_${m.record.kind}`]}>
                      <a href={href({ mark: m.evidenceId })} aria-current={m === selected ? 'true' : undefined}>
                        <span className={s.listKind}>
                          <span aria-hidden="true">{STATE_SIGN[state]}</span> {labelOf(recordKindTerms, m.record.kind)} · {labelOf(markStateTerms, state)}
                        </span>
                        <span className={s.listTitle}>{m.record.title}</span>
                      </a>
                    </li>
                  );
                })}
              </ol>
            ) : (
              <p className="hint">Nothing in this version is marked yet.</p>
            )}
          </details>

          {view.elsewhere.length ? (
            <details className={s.marks} data-testid="elsewhere">
              <summary>
                {view.elsewhere.length} {view.elsewhere.length === 1 ? 'passage' : 'passages'} quoted from another version
              </summary>
              <ul className={s.markList}>
                {view.elsewhere.map(e => (
                  <li key={e.evidenceId}>
                    <a href={`/records/${e.recordId}`}>
                      <span className={s.listKind} data-code={e.anchorResult}>
                        {labelOf(recordKindTerms, e.record.kind)} · {labelOf(anchorResultTerms, e.anchorResult)}
                        {e.revisionNo ? ` · version ${e.revisionNo}` : ''}
                      </span>
                      <span className={s.listTitle}>{e.record.title}</span>
                      <span className={s.listQuote}>“{e.excerpt}”</span>
                    </a>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </aside>
      </div>
    </div>
  );
}
