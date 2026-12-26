import type { AnchorResult, LifecycleStatus, ReviewState, StatedRole, StatementMode } from '@poii/contracts';
import { actorName, describeTime, type ConflictSource, type TimeConflictValue } from '@/lib/format';
import { anchorResultTerms, captureFidelityTerms } from '@/lib/labels';
import {
  codeTitle,
  labelOf,
  lifecycleStatusTerms,
  recordKindTerms,
  reviewStateTerms,
  statedRoleTerms,
  statementModeTerms,
  timeStatusTerms,
  type Term,
} from '@/lib/record-labels';

/**
 * A tag that shows the plain label and keeps the code in `data-code` and the tooltip (ADR-0014): people read
 * the word, tests, scripts and agents can still read the exact code.
 */
export function CodeTag({
  terms,
  code,
  tone,
  testId,
}: {
  terms: Record<string, Term>;
  code: string;
  tone?: string;
  testId?: string;
}) {
  return (
    <span className={`tag${tone ? ` ${tone}` : ''}`} data-code={code} data-testid={testId} title={codeTitle(terms, code)}>
      {labelOf(terms, code)}
    </span>
  );
}

// Red is for Delete only (the owner's decision of 2026-12-15): a rejected record, a never-send source, a passage not
// found and competing times are said in words on the neutral pair.
export function ReviewBadge({ state }: { state: ReviewState }) {
  const tone = state === 'confirmed' ? 'ok' : state === 'rejected' ? undefined : 'warn';
  return <CodeTag terms={reviewStateTerms} code={state} tone={tone} testId="review-state" />;
}

export function StatusBadge({ status }: { status: LifecycleStatus }) {
  // Neutral for every stage, "Stage not known" too: amber is the colour of what waits for review.
  return <CodeTag terms={lifecycleStatusTerms} code={status} testId="lifecycle-status" />;
}

/** A record's kind: its word, as a plain tag on its tag pair (a decision blue, the others neutral). No shape. */
export function KindBadge({ kind }: { kind: string }) {
  return (
    <span className="tag kind" data-code={kind} data-testid="record-kind" title={codeTitle(recordKindTerms, kind)}>
      {labelOf(recordKindTerms, kind)}
    </span>
  );
}

export function AiBadge({ allowed }: { allowed: boolean }) {
  return allowed ? (
    <span className="tag" data-code="ai_allowed" title="May be sent to an AI provider when AI is switched on (aiAllowed: true)">
      May be sent to AI
    </span>
  ) : (
    <span className="tag" data-code="never_send_to_ai" title="Never sent to any AI provider (aiAllowed: false)">
      Never sent to AI
    </span>
  );
}

/** Beside a source whose words an assistant retold (ADR-0026, open question 8): POII cannot check them. */
export function RetoldTag() {
  return <CodeTag terms={captureFidelityTerms} code="retold" testId="retold" />;
}

export function AnchorBadge({ result }: { result: AnchorResult }) {
  const tone = result === 'exact' ? 'ok' : result === 'moved' ? 'warn' : undefined;
  return <CodeTag terms={anchorResultTerms} code={result} tone={tone} testId="anchor-result" />;
}

/** Who said it, in which role and mode. Never mixed with approval. */
export function Attribution({
  by,
  role,
  mode,
}: {
  by: string | null;
  role: StatedRole;
  mode: StatementMode;
}) {
  return (
    <span className="attribution" data-testid="attribution">
      <span className="tag" data-testid="stated-by">said by {by ? actorName(by) : 'nobody recorded'}</span>
      <CodeTag terms={statedRoleTerms} code={role} tone={role === 'assistant' ? 'warn' : undefined} testId="stated-role" />
      <CodeTag terms={statementModeTerms} code={mode} testId="statement-mode" />
    </span>
  );
}

export function TimeValue({
  value,
  status,
  conflicts,
  sources = [],
}: {
  value: string | null;
  status: string;
  conflicts?: TimeConflictValue[] | null;
  /** Titles for the sources competing values name; a source that is not listed is linked without a title. */
  sources?: ConflictSource[];
}) {
  const shown = describeTime(value, status, conflicts ?? null);
  // describeTime lists the competing values in their own order; only then does a value's source line up.
  const sourceIds = shown.conflicts.length === (conflicts?.length ?? 0) ? (conflicts ?? []).map(c => c.sourceId) : [];
  if (shown.tone === 'conflicting') {
    return (
      <span>
        <CodeTag terms={timeStatusTerms} code="conflicting" testId="time-status" />
        {shown.conflicts.length ? (
          <ul className="compact">
            {shown.conflicts.map((c, i) => {
              const sourceId = sourceIds[i];
              return (
                <li key={i}>
                  {c}
                  {sourceId ? (
                    <>
                      {' · source: '}
                      <a href={`/sources/${sourceId}/read`} data-testid="conflict-source">
                        {sources.find(s => s.id === sourceId)?.title ?? `not cited by this record (…${sourceId.slice(-8)})`}
                      </a>
                    </>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : (
          <span className="muted"> no competing values recorded</span>
        )}
      </span>
    );
  }
  if (shown.tone === 'unknown') return <span className="tag warn" data-code="unknown" data-testid="time-status">{shown.text}</span>;
  if (shown.tone === 'na') return <span className="muted" data-code="not_applicable" data-testid="time-status">{shown.text}</span>;
  return <time dateTime={value ?? undefined}>{shown.text}</time>;
}
