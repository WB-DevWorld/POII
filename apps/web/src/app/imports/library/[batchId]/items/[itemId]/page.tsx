import type { Metadata } from 'next';
import type { ImportBatchView, ImportItemList, ImportItemPreview } from '@poii/contracts';
import { ActionForm, SubmitButton } from '@/components/ActionForm';
import { LayoutPreview } from '@/components/LayoutPreview';
import { ProblemNotice } from '@/components/ProblemNotice';
import { apiTry } from '@/lib/api';
import { codeTitle, importDecisionTerms, importItemStatusTerms, importStateTerms, labelOf } from '@/lib/labels';
import { plural } from '@/lib/labelling';
import { decideOneAction } from '../../../actions';
import s from '../../../library.module.css';

export const metadata: Metadata = { title: 'Read before importing' };

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Params = Promise<{ batchId: string; itemId: string }>;

// ADR-0015 §4: one conversation or document of a batch, read before anything is imported. Choosing what to do
// with it moves on to the next item, so a whole export can be gone through one by one.
export default async function ItemPage({ params }: { params: Params }) {
  const { batchId, itemId } = await params;
  if (!ID.test(batchId) || !ID.test(itemId)) return <p className="notice warn">This item does not exist.</p>;
  const [preview, batch] = await Promise.all([
    apiTry<ImportItemPreview>(`/v1/import-batches/${batchId}/items/${itemId}`),
    apiTry<ImportBatchView>(`/v1/import-batches/${batchId}`),
  ]);
  const here = `/imports/library/${batchId}`;
  if (!preview.ok) {
    return (
      <section className={s.library}>
        <h1>Read before importing</h1>
        <ProblemNotice problem={preview.problem} title="This item could not be read." />
        <p>
          <a href={here}>Back to the batch</a>
        </p>
      </section>
    );
  }
  const { item, text, layout } = preview.data;
  const [before, after] = await Promise.all([
    item.position > 0 ? apiTry<ImportItemList>(`/v1/import-batches/${batchId}/items?offset=${item.position - 1}&limit=1`) : null,
    apiTry<ImportItemList>(`/v1/import-batches/${batchId}/items?offset=${item.position + 1}&limit=1`),
  ]);
  const previous = before?.ok ? before.data.items[0] : undefined;
  const next = after.ok ? after.data.items[0] : undefined;
  const total = batch.ok ? batch.data.progress.total : null;
  const project = item.projectId && batch.ok ? batch.data.projects.find(p => p.id === item.projectId)?.name ?? item.projectId : item.projectId;

  return (
    <section className={s.library} data-testid="library-item">
      <p className="crumbs">
        <a href="/imports/library">Import library</a> <span aria-hidden="true">›</span> <a href={here}>This batch</a>
      </p>
      <h1>{item.title}</h1>
      <p className={s.meta}>
        Item {item.position + 1}
        {total ? ` of ${total}` : ''} ·{' '}
        {item.kind === 'conversation' ? `${plural(item.messageCount ?? 0, 'message', 'messages')}${item.createdAt ? ` · started ${item.createdAt.slice(0, 10)}` : ''}` : `Document · ${item.fileName}`}
        {project ? ` · project ${project}` : ''}
      </p>
      <p className={s.tags}>
        <span className="tag" data-code={item.existingState} title={codeTitle(importStateTerms, item.existingState)}>
          {labelOf(importStateTerms, item.existingState)}
        </span>
        <span className="tag" data-code={item.decision} data-testid="item-decision" title={codeTitle(importDecisionTerms, item.decision)}>
          {labelOf(importDecisionTerms, item.decision)}
        </span>
        {item.importStatus !== 'not_imported' ? <span className="tag" data-code={item.importStatus}>{labelOf(importItemStatusTerms, item.importStatus)}</span> : null}
        {item.sourceId ? <a href={`/sources/${item.sourceId}/read`}>Read it in POII</a> : null}
        {item.existingSourceId && !item.sourceId ? <a href={`/sources/${item.existingSourceId}/read`}>Read POII’s copy</a> : null}
      </p>

      <ActionForm action={decideOneAction} aria-label="Choose what to do with this item" className={s.decide} testId="decide-one">
        <input type="hidden" name="batchId" value={batchId} />
        <input type="hidden" name="itemId" value={item.id} />
        {next ? <input type="hidden" name="nextItemId" value={next.id} /> : null}
        <SubmitButton name="decision" value="bring_in">Bring in{next ? ', next' : ''}</SubmitButton>
        <SubmitButton className="secondary" name="decision" value="skip">Skip{next ? ', next' : ''}</SubmitButton>
        <SubmitButton className="secondary" name="decision" value="later">Later{next ? ', next' : ''}</SubmitButton>
      </ActionForm>

      <nav className={s.nav} aria-label="Items of this batch">
        {previous ? <a href={`${here}/items/${previous.id}`}>Previous item</a> : <span />}
        <a href={here}>All items</a>
        {next ? <a href={`${here}/items/${next.id}`} data-testid="next-item">Next item</a> : <span />}
      </nav>

      <LayoutPreview text={text} layout={layout} />
    </section>
  );
}
