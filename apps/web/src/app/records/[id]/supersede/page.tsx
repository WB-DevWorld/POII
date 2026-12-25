import type { Metadata } from 'next';
import type { ActorView, RecordDetail, SourceView } from '@poii/contracts';
import { supersedeRecordAction } from '@/app/actions';
import { DraftForm } from '@/app/offline/DraftForm';
import { SubmitButton } from '@/components/ActionForm';
import { ProblemNotice } from '@/components/ProblemNotice';
import { OtherRecordFields, RecordFields } from '@/components/RecordFields';
import { apiTry } from '@/lib/api';
import { conflictSourceList, lineRange } from '@/lib/format';
import { codeTitle, evidenceRoleTerms, labelOf } from '@/lib/labels';
import { draftSpec } from '@/lib/offline-drafts-forms';
import { offlinePerson } from '@/lib/offline-person';
import { recordDerived } from '@/lib/offline-store';
import { shortQuote } from '@/lib/rows';
import s from '../record.module.css';

export const metadata: Metadata = { title: 'Replace a record' };

type Params = Promise<{ id: string }>;

export default async function SupersedePage({ params }: { params: Params }) {
  const { id } = await params;
  const [result, actors, sources, person] = await Promise.all([
    apiTry<RecordDetail>(`/v1/records/${encodeURIComponent(id)}`),
    apiTry<ActorView[]>('/v1/actors'),
    // The newest 100 (owner's page budget: lists of at most 100); a passage of an older one is added from its own page.
    apiTry<SourceView[]>('/v1/sources?limit=100'),
    offlinePerson(),
  ]);
  if (!result.ok) {
    return (
      <section>
        <h1>Replace a record</h1>
        <ProblemNotice problem={result.problem} title="The record to replace could not be shown." />
        <p>
          <a href="/records">Back to records</a>
        </p>
      </section>
    );
  }
  const record = result.data;
  const available = record.evidence.filter(e => e.available && e.sourceId);
  // Who said it is chosen from the list of people: when that list lacks the old record's speaker, the fold that keeps
  // the other details starts open, so the loss is seen.
  const keepsSpeaker = !record.statedByActorId || (actors.ok && actors.data.some(a => a.id === record.statedByActorId));
  // Sources a competing time value can be said to come from: what the old record cites, and what its values already name.
  const timeSources = conflictSourceList(
    available.map(e => ({ id: e.sourceId as string, title: e.sourceTitle ?? 'Source' })),
    record.timeConflicts,
  );
  return (
    <section className={s.record}>
      <p className="crumbs">
        <a href={`/records/${record.id}`}>Back to the record</a>
      </p>
      <h1 className={s.longTitle}>Replace: {record.title}</h1>
      <p className="lede" data-testid="page-purpose">
        Write the record that should replace this one: it is saved <strong>awaiting review</strong>, and the old record stays current
        until someone with authority confirms the new one.
      </p>
      {/* Typed drafts (ADR-0015 §10): the title and text stay on the device until they can be sent. */}
      <DraftForm
        action={supersedeRecordAction}
        className={`card stack ${s.form}`}
        aria-label="Replacement record"
        testId="supersede-form"
        draft={draftSpec(person, 'record-supersede', [record.id], `record:${record.id}`, recordDerived(record))}
      >
        <input type="hidden" name="recordId" value={record.id} />
        {/* What changes comes first: the new words, then the passages they rest on. */}
        <RecordFields idPrefix="sup" actors={[]} defaults={record} wordsOnly />
        <fieldset>
          <legend>Evidence to keep</legend>
          {available.length === 0 ? <p className="hint">The old record has no passage that can still be shown; add one below.</p> : null}
          {available.map(e => (
            <label key={e.id} className="check">
              <input
                type="checkbox"
                name="keepEvidence"
                defaultChecked
                value={[e.sourceId, e.revisionId ?? e.locator.revisionId, e.locator.startChar, e.locator.endChar, e.role].join('|')}
              />{' '}
              {/* The words first, then where they are from; what kind of evidence it is comes last, with its code. */}
              <span>
                “<mark>{shortQuote(e.locator.excerpt, 160)}</mark>”{' '}
                <span className="muted">
                  In {e.sourceTitle ?? 'a source'}, {lineRange(e.locator.startLine, e.locator.endLine)} ·{' '}
                  <span data-code={e.role} title={codeTitle(evidenceRoleTerms, e.role)}>
                    {labelOf(evidenceRoleTerms, e.role)}
                  </span>
                </span>
              </span>
            </label>
          ))}
          {available.length ? (
            <p className="notice warn" data-testid="old-quotes-only">
              These are the old record’s own words. Add the passage where the new words were said: by its position below, or, once this
              is saved, with “Cite another passage” on the new record’s page.
            </p>
          ) : null}
          <details>
            <summary className="fold">Add another passage by position</summary>
            <p className="hint">
              Positions count characters from the start of the source&apos;s current revision. Adding a
              passage from the source, by selecting it in the text, is usually easier.
            </p>
            <label htmlFor="sup-source">Source</label>
            <select id="sup-source" name="sourceId" defaultValue="">
              <option value="">None</option>
              {(sources.ok ? sources.data : []).map(source => (
                <option key={source.id} value={source.id}>{source.title}</option>
              ))}
            </select>
            <div className="inline-fields">
              <div>
                <label htmlFor="sup-start">Start position</label>
                <input id="sup-start" name="startChar" inputMode="numeric" pattern="[0-9]*" />
              </div>
              <div>
                <label htmlFor="sup-end">End position</label>
                <input id="sup-end" name="endChar" inputMode="numeric" pattern="[0-9]*" />
              </div>
              <div>
                {/* Not "sup-role": RecordFields below uses that id for the stated role (WCAG 4.1.2, one id each). */}
                <label htmlFor="sup-evidence-role">Kind of evidence</label>
                <select id="sup-evidence-role" name="evidenceRole" defaultValue="primary">
                  <option value="primary">Main evidence</option>
                  <option value="supporting">Supporting</option>
                </select>
              </div>
            </div>
          </details>
        </fieldset>
        <details data-testid="old-details" open={!keepsSpeaker}>
          <summary className="fold">Other details, kept from the old record: its kind, stage, who said it and times</summary>
          <OtherRecordFields idPrefix="sup" actors={actors.ok ? actors.data : []} defaults={{ ...record, timeConflicts: record.timeConflicts }} conflictSources={timeSources} />
        </details>
        <p className={`hint ${s.closing}`}>
          Once the replacement is confirmed, the old record stops being current and the confirmation records which record it replaced.
          Nothing is deleted.
        </p>
        <div className="row actions">
          <SubmitButton>Save the replacement for review</SubmitButton>
          <a className="button secondary" href={`/records/${record.id}`}>Cancel</a>
        </div>
      </DraftForm>
    </section>
  );
}
