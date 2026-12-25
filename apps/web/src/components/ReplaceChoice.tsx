import type { ReactNode } from 'react';
import type { CurrentDecision } from '@poii/contracts';
import { confirmRecordAction, replaceEarlierAction } from '@/app/actions';
import { DraftForm } from '@/app/offline/DraftForm';
import { SubmitButton } from '@/components/ActionForm';
import { formatDay } from '@/lib/format';
import type { DraftSpec } from '@/lib/offline-drafts-forms';
import { REPLACE_SHOWN } from '@/lib/replacing';
import s from './ReplaceChoice.module.css';

// ADR-0015 §3, "replace an earlier decision" (search, pick, explain), in sight at the moment of confirming: a first-use
// finding (ADR-0015 step 9) was that it sat in a closed fold under the plain Confirm, so a new decision got confirmed
// beside the one it was meant to replace. Both are plain forms and links, so they work without JavaScript.

type Find = {
  /** The page the search goes back to. */
  action: string;
  /** What that page needs to show the same place (the mark, the version). */
  hidden: Record<string, string>;
  /** The words searched for. */
  query: string;
};

/** The search for the earlier decision, when there are more than REPLACE_SHOWN or words were typed. */
function FindEarlier({ find, total, id }: { find: Find; total: number; id: string }) {
  if (total <= REPLACE_SHOWN && !find.query) return null;
  return (
    <form method="get" action={`${find.action}#replace-earlier`} className={s.find} role="search" aria-label="Find the earlier decision">
      {Object.entries(find.hidden).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <label htmlFor={`${id}-q`}>Find the earlier decision</label>
      <input id={`${id}-q`} name="replace" type="search" defaultValue={find.query} maxLength={200} placeholder="Part of its title" />
      <button type="submit" className="secondary">Find</button>
    </form>
  );
}

/**
 * For a decision awaiting review while others count as decided: "Does it replace an earlier decision?", the decisions
 * in force to choose from, an optional reason, and "Confirm, and it replaces an earlier decision". The approval then
 * names the earlier decision, which stops counting; the person confirming and their authority are recorded as for any
 * confirmation. Comes before the plain Confirm, which follows it as the answer "it replaces nothing".
 */
export function ReplaceChoice({
  recordId, choices, total, find, back, draft, id, testId,
}: {
  recordId: string;
  choices: CurrentDecision[];
  total: number;
  find: Find;
  /** Hidden fields that bring the person back where they were (the reading view's `readSource`, …). */
  back?: ReactNode;
  draft: DraftSpec | undefined;
  id: string;
  testId: string;
}) {
  return (
    <section className={s.replace} id="replace-earlier" aria-labelledby={`${id}-title`} data-testid={testId}>
      <h3 id={`${id}-title`} className={s.title}>Does it replace an earlier decision?</h3>
      <p className={s.hint}>Choose it, then confirm. The earlier decision stops counting as decided; it is kept, with its history.</p>
      <FindEarlier find={find} total={total} id={id} />
      {choices.length ? (
        <DraftForm action={confirmRecordAction} aria-label="Confirm, and it replaces an earlier decision" testId={`${testId}-form`} draft={draft}>
          <input type="hidden" name="recordId" value={recordId} />
          <input type="hidden" name="replacing" value="1" />
          {back}
          <fieldset className={s.choices}>
            <legend>It replaces</legend>
            {choices.map(d => (
              <label key={d.record.id} className={s.choice}>
                <input type="radio" name="antecedentRecordId" value={d.record.id} required />
                <span>
                  {d.record.title}
                  <span className={s.when}>Decided {formatDay(d.approval.approvedAt)}</span>
                </span>
              </label>
            ))}
          </fieldset>
          {!find.query && total > choices.length ? (
            <p className={s.hint}>
              The {choices.length} newest of {total} decisions in force. Find another by words from its title.
            </p>
          ) : null}
          <label htmlFor={`${id}-note`}>Why it replaces it (optional)</label>
          <input id={`${id}-note`} name="note" maxLength={2000} />
          <SubmitButton className="secondary">Confirm, and it replaces an earlier decision</SubmitButton>
        </DraftForm>
      ) : (
        <p className={s.hint}>No decision in force matches these words. Try other words, or empty the box to list them again.</p>
      )}
    </section>
  );
}

/** The line before the plain Confirm when ReplaceChoice is shown above it. */
export function PlainConfirmLead() {
  return <p className={s.plain}>If it replaces nothing:</p>;
}

/**
 * After a decision was confirmed on its own while others count as decided (the notice "Does this replace an earlier
 * decision? Choose which"). A confirmed decision takes no antecedent afterwards, so the choice confirms a replacement
 * of the earlier decision, written with this one's words and passage, whose approval names this one
 * (actions.ts replaceEarlierAction): afterwards only that replacement counts, and both earlier records keep their history.
 */
export function ReplaceEarlier({
  recordId, choices, total, find, back, id, testId,
}: {
  recordId: string;
  choices: CurrentDecision[];
  total: number;
  find: Find;
  back?: ReactNode;
  id: string;
  testId: string;
}) {
  return (
    <section className={s.replace} id="replace-earlier" aria-labelledby={`${id}-title`} data-testid={testId}>
      <h3 id={`${id}-title`} className={s.title}>Does it replace an earlier decision?</h3>
      <p className={s.hint}>
        Choose it, then confirm. The earlier decision stops counting as decided. A confirmed decision is not changed afterwards, so POII
        keeps this one in the history and confirms its words again, as the replacement.
      </p>
      <FindEarlier find={find} total={total} id={id} />
      {choices.length ? (
        <DraftForm action={replaceEarlierAction} aria-label="Confirm as replacing an earlier decision" testId={`${testId}-form`} draft={undefined}>
          <input type="hidden" name="recordId" value={recordId} />
          {back}
          <fieldset className={s.choices}>
            <legend>It replaces</legend>
            {choices.map(d => (
              <label key={d.record.id} className={s.choice}>
                <input type="radio" name="antecedentRecordId" value={d.record.id} required />
                <span>
                  {d.record.title}
                  <span className={s.when}>Decided {formatDay(d.approval.approvedAt)}</span>
                </span>
              </label>
            ))}
          </fieldset>
          {!find.query && total > choices.length ? (
            <p className={s.hint}>
              The {choices.length} newest of {total} decisions in force. Find another by words from its title.
            </p>
          ) : null}
          <label htmlFor={`${id}-note`}>Why it replaces it (optional)</label>
          <input id={`${id}-note`} name="note" maxLength={2000} />
          <SubmitButton>Confirm as replacing it</SubmitButton>
        </DraftForm>
      ) : (
        <p className={s.hint}>No decision in force matches these words. Try other words, or empty the box to list them again.</p>
      )}
    </section>
  );
}
