import type { Metadata } from 'next';
import type { ImportBatchView, ImportItemList, ImportItemPreview, ImportItemView } from '@poii/contracts';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { ProblemNotice } from '@/components/ProblemNotice';
import { TechnicalDetails } from '@/components/TechnicalDetails';
import { apiTry } from '@/lib/api';
import { formatDay } from '@/lib/format';
import { codeTitle, importDecisionTerms, importItemStatusTerms, importStateTerms, labelOf } from '@/lib/labels';
import { plural } from '@/lib/labelling';
import r from '@/app/sources/[id]/read/reading.module.css';
import { decideOneAction } from '../../../actions';
import s from '../../../library.module.css';
import { nameOfUpload } from '../../../upload-name';
import { ItemText, itemPreamble } from './ItemText';

export const metadata: Metadata = { title: 'Not brought in yet' };

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Params = Promise<{ batchId: string; itemId: string }>;

/** What the status well says beside the item's import status: what it is, and what it cannot be until brought in. */
function statusWords(item: ImportItemView): string {
  switch (item.importStatus) {
    case 'imported':
      return 'This is in POII now, as a source you can read, mark and search there.';
    case 'queued':
      return 'Chosen and waiting for the import to reach it. Until it is in POII, it cannot be marked, labelled, searched or sent to AI.';
    case 'failed':
      return `The import could not bring it in${item.importError ? `: ${item.importError}` : '.'} Until it is in POII, it cannot be marked, labelled, searched or sent to AI.`;
    default:
      return 'This is not in POII. Until you bring it in, it cannot be marked, labelled, searched or sent to AI.';
  }
}

const STATUS_TONE: Record<ImportItemView['importStatus'], string> = { not_imported: 'warn', queued: 'warn', imported: 'ok', failed: '' };

// ADR-0015 §4, folded into the one Reader by ADR-0023 §5: one conversation or document of an upload, read in the
// Reader's own text (the reading view's layout and type, components/MarkedText.tsx) before anything is imported. It is
// read-only: nothing of it is in POII yet, so it has no marks, no selection to mark and no panel. A status well says
// so. Previous and next item are at the top; Bring in, Skip and Later sit in a bar docked at the bottom, after the text
// in reading order on every device, and choosing one moves on to the next item, so a whole export can be gone through
// one by one.
export default async function ItemPage({ params }: { params: Params }) {
  const { batchId, itemId } = await params;
  if (!ID.test(batchId) || !ID.test(itemId)) return <p className="notice warn">This item does not exist.</p>;
  const [preview, batch] = await Promise.all([
    apiTry<ImportItemPreview>(`/v1/import-batches/${batchId}/items/${itemId}`),
    apiTry<ImportBatchView>(`/v1/import-batches/${batchId}`),
  ]);
  const here = `/imports/library/${batchId}`;
  const name = batch.ok ? await nameOfUpload(batch.data) : 'This upload';
  if (!preview.ok) {
    return (
      <section className={s.library}>
        <nav className={`crumbs ${r.crumbs}`} aria-label="Where this item is">
          <a href="/imports/library">Bring in</a> <span aria-hidden="true">›</span> <a href={here}>{name}</a>
        </nav>
        <h1>An item of an upload</h1>
        <ProblemNotice problem={preview.problem} title="This item could not be read." />
        <p>
          <a href={here}>Back to the upload</a>
        </p>
      </section>
    );
  }
  const { item, text, layout } = preview.data;
  // A file's map (ADR-0025 §4, §9): its text is drawn under its pages, sheets and slides, as the Reader draws it.
  const parts = preview.data.parts?.map(p => ({ ...p, lineRuns: p.lineRuns ?? null }));
  const [before, after] = await Promise.all([
    item.position > 0 ? apiTry<ImportItemList>(`/v1/import-batches/${batchId}/items?offset=${item.position - 1}&limit=1`) : null,
    apiTry<ImportItemList>(`/v1/import-batches/${batchId}/items?offset=${item.position + 1}&limit=1`),
  ]);
  const previous = before?.ok ? before.data.items[0] : undefined;
  const next = after.ok ? after.data.items[0] : undefined;
  const total = batch.ok ? batch.data.progress.total : null;
  const project = item.projectId && batch.ok ? batch.data.projects.find(p => p.id === item.projectId)?.name ?? item.projectId : item.projectId;
  const where = `Item ${item.position + 1}${total ? ` of ${total}` : ''}`;
  const conversation = item.kind === 'conversation';
  const decided = item.decision !== 'undecided';
  const { blocks, note } = itemPreamble(text, layout);

  return (
    <div className={r.reader} data-testid="library-item" data-import-status={item.importStatus}>
      <header className={r.head}>
        <nav className={`crumbs ${r.crumbs}`} aria-label="Where this item is" data-testid="item-crumbs">
          <a href="/imports/library">Bring in</a> <span aria-hidden="true">›</span> <a href={here}>{name}</a>{' '}
          <span aria-hidden="true">›</span> <span aria-current="page">{where}</span>
        </nav>
        <div className={r.headRow}>
          <div className={r.headText}>
            <h1>{item.title}</h1>
            <p className={r.lead} data-testid="page-purpose">
          {conversation
            ? 'One conversation from an export, to read before you decide whether it comes into POII.'
            : 'One document from an upload, to read before you decide whether it comes into POII.'}
            </p>
          </div>
        </div>
        <div className={s.well} role="status" data-testid="item-status">
          <span className={`tag ${STATUS_TONE[item.importStatus]}`.trim()} data-code={item.importStatus} title={codeTitle(importItemStatusTerms, item.importStatus)}>
            {labelOf(importItemStatusTerms, item.importStatus)}
          </span>
          <span className={s.wellWords}>
            {statusWords(item)}
            {item.sourceId ? (
              <>
                {' '}
                <a href={`/sources/${item.sourceId}/read`}>Read it in POII</a>
              </>
            ) : null}
          </span>
        </div>
        <nav className={s.steps} aria-label="Items of this upload" data-testid="item-steps">
          {previous ? <a href={`${here}/items/${previous.id}`}>Previous item</a> : <span />}
          <span className={s.stepsHere}>{where}</span>
          {next ? (
            <a href={`${here}/items/${next.id}`} data-testid="next-item">
              Next item
            </a>
          ) : (
            <span />
          )}
        </nav>
        <p className={r.headTags}>
          <span className="tag" data-code={item.existingState} title={codeTitle(importStateTerms, item.existingState)}>
            {labelOf(importStateTerms, item.existingState)}
          </span>
          <span
            className={`tag${item.decision === 'bring_in' ? ' ok' : ''}`}
            data-code={item.decision}
            data-testid="item-decision"
            title={codeTitle(importDecisionTerms, item.decision)}
          >
            {decided ? `Chosen: ${labelOf(importDecisionTerms, item.decision)}` : labelOf(importDecisionTerms, item.decision)}
          </span>
        </p>
      </header>

      <ItemText text={text} layout={layout} blocks={blocks} parts={parts} label={conversation ? 'The conversation' : 'The document'} />

      {/* Under the text, as in the Reader: what else is known of it. */}
      <footer className={r.about}>
        <p className={r.meta} data-testid="item-meta">
          {conversation
            ? `${plural(item.messageCount ?? 0, 'message', 'messages')}${item.createdAt ? ` · started ${formatDay(item.createdAt)}` : ''}`
            : `Document · ${item.fileName}`}
          {project ? ` · project “${project}” in the export` : ''}
        </p>
        <p className={r.meta} data-testid="item-state">
          {importStateTerms[item.existingState]?.meaning}
          {item.existingSourceId && !item.sourceId ? (
            <>
              {' '}
              <a href={`/sources/${item.existingSourceId}/read`}>Read POII’s copy</a>
            </>
          ) : null}
        </p>
        <TechnicalDetails
          testId="item-technical"
          rows={[
            ['Import item id', item.id],
            ['Origin key', item.originKey],
            ['File', conversation ? item.fileName : null],
            ['Written above the messages', note],
          ]}
        />
      </footer>

      <ActionForm action={decideOneAction} aria-label="Choose what to do with this item" className={s.actbar} testId="decide-one">
        <input type="hidden" name="batchId" value={batchId} />
        <input type="hidden" name="itemId" value={item.id} />
        {next ? <input type="hidden" name="nextItemId" value={next.id} /> : null}
        <SubmitButton name="decision" value="bring_in">Bring in{next ? ', next' : ''}</SubmitButton>
        <SubmitButton className="secondary" name="decision" value="skip">Skip{next ? ', next' : ''}</SubmitButton>
        <SubmitButton className="secondary" name="decision" value="later">Later{next ? ', next' : ''}</SubmitButton>
        <a className={s.allItems} href={here}>
          All items
        </a>
      </ActionForm>
    </div>
  );
}
