import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import type { ReadingView, RecordSummary } from '@poii/contracts';
import { Attribution, KindBadge } from '@/components/Badges';
import { LayoutPreview } from '@/components/LayoutPreview';
import { apiTry } from '@/lib/api';
import { sourceKindWords, sourceTextName } from '@/lib/file-parts';
import { formatTime } from '@/lib/format';
import { labelOf, markStateTerms, recordKindTerms } from '@/lib/labels';
import { offlinePerson } from '@/lib/offline-person';
import { itemOfPath, keptMarks, sourceMeta } from '@/lib/offline-store';
import { markStateOf } from '@/lib/reading';
import { CopyMetaTag, CopyNotice, NotKeptPage } from '../../CopyParts';

// The copy of a source that a device keeps for reading offline (ADR-0015 §10). The service worker fetches it after
// the person reads the source, and shows it, from the device, when the source is opened without a connection.
//
// It shows the source alone: its text laid out as in the reading view (a file that is not text under the headings of
// its pages, sheets and slides, as the Reader shows it; ADR-0025 §7: the text layer only, never the original), and the
// marks of records that may leave the server (lib/offline-store.ts), each with its kind, state, who said it and the
// passage. No menu, side panes or forms, and nothing else about the workspace. A never-send source, or one too long
// to keep, gets a page that says so and shows nothing of it; the worker keeps nothing then, and drops a copy it kept
// before.

export const metadata: Metadata = { title: 'Offline copy' };

export default async function SourceCopyPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const item = itemOfPath(`/sources/${id}`);
  if (!item) notFound();
  const key = `source:${item.id}`;
  const [reading, records, person] = await Promise.all([
    apiTry<ReadingView>(`/v1/sources/${encodeURIComponent(item.id)}/reading`),
    apiTry<RecordSummary[]>(`/v1/sources/${encodeURIComponent(item.id)}/records`),
    offlinePerson(),
  ]);
  if (!reading.ok && reading.problem.status === 404) notFound();
  if (!reading.ok || !records.ok || !person) return <NotKeptPage item={key} reason="unavailable" />;

  const view = reading.data;
  const meta = sourceMeta(view, records.data, person, new Date());
  if (!meta.keep) return <NotKeptPage item={key} reason={meta.reason} />;

  const marks = keptMarks(view);
  const left = view.marks.filter(m => !m.record.aiAllowed).length;
  // Named as the Reader names it: a conversation, a file by its kind (PDF), or a document.
  const file = view.revision.reading && view.revision.original ? view.revision.original : null;
  return (
    <article data-testid="offline-copy" data-item={meta.item}>
      <CopyMetaTag meta={meta} />
      <CopyNotice savedAt={meta.savedAt} />
      <h1>{view.source.title}</h1>
      <p className="hint" data-testid="offline-copy-summary">
        {sourceKindWords(view.layout, file?.mediaType)} · Version {view.revision.revisionNo}, saved{' '}
        {formatTime(view.revision.createdAt)} · {marks.length} marked {marks.length === 1 ? 'passage' : 'passages'}
      </p>
      <LayoutPreview
        text={view.revision.contentText}
        layout={view.layout}
        parts={view.parts}
        marks={marks.map((m, i) => ({ start: m.startChar, end: m.endChar, n: i + 1 }))}
        label={sourceTextName(view.layout.kind, !!view.parts)}
        testId="offline-text"
      />
      {left ? (
        <p className="hint" data-testid="offline-left-out">
          {left === 1 ? 'One mark is' : `${left} marks are`} not kept on this device: {left === 1 ? 'it quotes' : 'they quote'} material that is never sent to AI.
        </p>
      ) : null}
      <h2 id="marks-title">Marks ({marks.length})</h2>
      {marks.length === 0 ? (
        <p className="hint">Nothing in it is marked.</p>
      ) : (
        <ul className="plain" aria-labelledby="marks-title" data-testid="offline-marks">
          {marks.map((mark, i) => (
            <li key={mark.evidenceId} id={`mark-${i + 1}`} className="card" data-testid="offline-copy-mark">
              <p className="row tags">
                <strong>{i + 1}.</strong> <strong>{mark.record.title}</strong> <KindBadge kind={mark.record.kind} />
                <span className="tag" data-code={markStateOf(mark.record)}>{labelOf(markStateTerms, markStateOf(mark.record))}</span>
              </p>
              <p>
                <Attribution by={mark.record.statedByDisplayName} role={mark.record.statedRole} mode={mark.record.statementMode} />
              </p>
              <div className="excerpt">
                <blockquote>{view.revision.contentText.slice(mark.startChar, mark.endChar)}</blockquote>
              </div>
              <p>
                <a href={`/records/${encodeURIComponent(mark.recordId)}`}>Open this {labelOf(recordKindTerms, mark.record.kind).toLowerCase()}</a>
              </p>
            </li>
          ))}
        </ul>
      )}
    </article>
  );
}
