import type { SharedApproval, SharedEvidence, SharedItem, SharedRecord } from '@poii/contracts';
import { Fragment, type ReactNode } from 'react';
import { AnchorBadge, Attribution, CodeTag, KindBadge, ReviewBadge, StatusBadge, TimeValue } from '@/components/Badges';
import { LayoutPreview } from '@/components/LayoutPreview';
import rows from '@/components/SettingsRows.module.css';
import { placeWords, sourceKindWords, sourceTextName } from '@/lib/file-parts';
import { formatTime, lineRange } from '@/lib/format';
import { authorityTerms, changeKindTerms, evidenceRoleTerms, sourceKindTerms, stalenessTerms } from '@/lib/labels';
import s from './shared.module.css';

// What a guest reads on a shared page (ADR-0016 slice 2), one view per kind. Only what the API sent: no ids, no links
// into POII (the guest has no account), people by name. Who said something stays apart from who confirmed it, as on
// every other page. Everything is drawn as text, never as HTML. A passage of a file that is not text names its place
// ("page 4", "sheet Prices, B2:D9"), as the API sent it (ADR-0025 §3, §7); a text source's passage shows as before.
// ADR-0023 §6: a row leads with its words (the title, or the quoted passage), then the date; its kind and state come
// after, as tags.
// ADR-0023 §3: the title, then the line that says what this is (`intro`, the same for every kind), then cards, each
// with its heading inside. Exact words of a source are under the yellow marker, and nothing else is.
// A shared source is named as the Reader names it: a conversation, a file by its kind ("PDF"), or a document. A file
// that is not text is read under the headings of its pages, sheets and slides, from its map (ADR-0025 §4, §7): the
// text layer and its places, nothing of the original.
// ADR-0023 §3: the title, then the line that says what this is (`intro`, the same for every kind), then cards, each
// with its heading inside. Exact words of a source are under the yellow marker, and nothing else is.

type Conversation = Extract<SharedItem, { kind: 'conversation' }>;
type Story = Extract<SharedItem, { kind: 'story' }>;
type Picture = Extract<SharedItem, { kind: 'picture' }>;
type Pack = Extract<SharedItem, { kind: 'context_pack' }>;

function RecordTags({ record }: { record: SharedRecord }) {
  return (
    <span className="row tags">
      <KindBadge kind={record.kind} />
      <ReviewBadge state={record.reviewState} />
      <StatusBadge status={record.lifecycleStatus} />
    </span>
  );
}

/** The exact words of a source, under the marker. */
function Quote({ children }: { children: ReactNode }) {
  return <blockquote className={s.quote}><mark>{children}</mark></blockquote>;
}

function Approval({ approval }: { approval: SharedApproval }) {
  return (
    <span data-testid="shared-approval">
      Confirmed by <strong>{approval.approvedByDisplayName}</strong>{' '}
      <CodeTag terms={authorityTerms} code={approval.authority} testId="authority" /> {formatTime(approval.approvedAt)}
      {approval.note ? <span className="hint"> · {approval.note}</span> : null}
    </span>
  );
}

function Evidence({ evidence }: { evidence: SharedEvidence }) {
  return (
    <li className={s.evidence} data-testid="shared-evidence">
      {evidence.available ? <Quote>{evidence.excerpt}</Quote> : <p className="hint">{evidence.excerpt}</p>}
      <p className="row tags">
        <strong>{evidence.sourceTitle ?? 'A source'}</strong>
        {evidence.place ? <span className="hint" data-testid="shared-evidence-place">{placeWords(evidence.place)}</span> : null}
        <span className="hint">{lineRange(evidence.startLine, evidence.endLine)}</span>
        {evidence.revisionNo ? <span className="hint">version {evidence.revisionNo}</span> : null}
        <CodeTag terms={evidenceRoleTerms} code={evidence.role} />
        <AnchorBadge result={evidence.anchorResult} />
      </p>
    </li>
  );
}

export function SharedConversationView({ item, intro }: { item: Conversation; intro: ReactNode }) {
  const marks = item.marks.flatMap((mark, i) => mark.spans.map(span => ({ start: span.startChar, end: span.endChar, n: i + 1 })));
  // A conversation in turns brings a box for each turn; any other text is one card.
  const turns = item.layout.blocks.some(block => block.type === 'message');
  return (
    <>
      <h1 data-testid="shared-title">{item.source.title}</h1>
      <p className={`row tags ${s.facts}`}>
        <span data-testid="shared-what">{sourceKindWords(item.layout, item.parts ? item.source.mediaType : null)}</span>
        <CodeTag terms={sourceKindTerms} code={item.source.kind} />
        <span className="hint">
          version {item.revision.revisionNo}, saved {formatTime(item.revision.createdAt)}
        </span>
      </p>
      {intro}
      <div className={turns ? s.text : `card ${s.text}`}>
        <LayoutPreview
          text={item.revision.contentText}
          layout={item.layout}
          parts={item.parts}
          marks={marks}
          label={sourceTextName(item.layout.kind, !!item.parts)}
          testId="shared-text"
        />
      </div>
      <h2 id="marks-title">Marks ({item.marks.length})</h2>
      {item.marks.length === 0 ? (
        <p className="hint" data-testid="shared-marks-none">Nothing in it has been marked and confirmed yet.</p>
      ) : (
        <ul className={s.cards} aria-labelledby="marks-title" data-testid="shared-marks">
          {item.marks.map((mark, i) => (
            <li key={i} id={`mark-${i + 1}`} className="card" data-testid="shared-mark">
              <p className={s.head}>
                <span className={s.name}><strong>{i + 1}.</strong> <strong>{mark.record.title}</strong></span> <KindBadge kind={mark.record.kind} />
              </p>
              {mark.record.body && mark.record.body !== mark.record.title ? <p className={s.body}>{mark.record.body}</p> : null}
              {mark.spans.map((span, j) => (
                <Fragment key={j}>
                  <Quote>{item.revision.contentText.slice(span.startChar, span.endChar)}</Quote>
                  {span.place ? <p className="hint" data-testid="shared-mark-place">{placeWords(span.place)}</p> : null}
                </Fragment>
              ))}
              <p>
                <Attribution by={mark.record.statedByDisplayName} role={mark.record.statedRole} mode={mark.record.statementMode} />
              </p>
              {mark.approval ? <p><Approval approval={mark.approval} /></p> : null}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

export function SharedStoryView({ item, intro }: { item: Story; intro: ReactNode }) {
  const record = item.record;
  return (
    <>
      <h1 data-testid="shared-title">{record.title}</h1>
      <p className={s.facts}><RecordTags record={record} /></p>
      {intro}
      {record.rejectedAt ? (
        <p className="notice danger" role="status">
          Rejected {formatTime(record.rejectedAt)}
          {record.rejectionReason ? `: ${record.rejectionReason}` : ''}
        </p>
      ) : null}
      {item.replacedBy.length ? (
        <p className="notice warn" role="status" data-testid="shared-replaced-by">
          Replaced by {item.replacedBy.map(r => `“${r.title}”`).join(', ')}.
        </p>
      ) : null}
      <div className="card">
        {record.body ? <p className={`${s.body} ${s.words}`} data-testid="shared-body">{record.body}</p> : null}
        <dl className={`meta ${s.about}`}>
          <div>
            <dt>Who said it</dt>
            <dd><Attribution by={record.statedByDisplayName} role={record.statedRole} mode={record.statementMode} /></dd>
          </div>
          <div>
            <dt>In effect from</dt>
            <dd><TimeValue value={record.effectiveAt} status={record.effectiveAtStatus} conflicts={record.timeConflicts} /></dd>
          </div>
          <div>
            <dt>Last seen to hold</dt>
            <dd><TimeValue value={record.observedAt} status={record.observedAtStatus} conflicts={record.timeConflicts} /></dd>
          </div>
          <div>
            <dt>Recorded</dt>
            <dd>{formatTime(record.recordedAt)}</dd>
          </div>
        </dl>
      </div>
      <div className="card">
        <h2>Where it was said ({item.evidence.length})</h2>
        {item.evidence.length ? <ul className={s.plain}>{item.evidence.map((e, i) => <Evidence key={i} evidence={e} />)}</ul> : <p className="hint">No quoted passage is shown.</p>}
      </div>
      <div className="card">
        <h2>Confirmed</h2>
        {item.approvals.length ? (
          <ul className={s.plain}>
            {item.approvals.map((approval, i) => <li key={i}><Approval approval={approval} /></li>)}
          </ul>
        ) : (
          <p className="hint">Not confirmed.</p>
        )}
      </div>
      {item.replaced.length ? (
        <div className="card">
          <h2>What it replaced</h2>
          <ul className={rows.rows} data-testid="shared-replaced">
            {item.replaced.map((r, i) => (
              <li key={i} className={rows.row}>
                <div className={rows.head}>
                  <p className={`${rows.text} ${rows.title}`}>{r.title}</p>
                  <RecordTags record={r} />
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="card">
        <h2 id="history-title">History</h2>
        {/* Rows, not a table (owner decision 16): when and who first, then the note, with what changed as a tag. */}
        <ul className={rows.rows} aria-labelledby="history-title" data-testid="shared-history">
          {item.versions.map(v => (
            <li key={v.versionNo} className={rows.row}>
              <div className={rows.head}>
                <div className={rows.text}>
                  <p className={rows.title}>{formatTime(v.changedAt)}</p>
                  <p className={rows.meta}>By {v.changedByDisplayName} · version {v.versionNo}</p>
                  {v.note ? <p className={rows.meta}>{v.note}</p> : null}
                </div>
                <div className={rows.tags}><CodeTag terms={changeKindTerms} code={v.changeKind} /></div>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </>
  );
}

export function SharedPictureView({ item, intro }: { item: Picture; intro: ReactNode }) {
  return (
    <>
      <h1 data-testid="shared-title">The current picture{item.project ? `: ${item.project.name}` : ''}</h1>
      {intro}
      <p className="lede">What is decided now and what is still open, as of this moment. Each decision shows where it was said.</p>
      <h2>Decided now ({item.decisions.length})</h2>
      {item.decisions.length === 0 ? (
        <p className="hint">Nothing is decided yet.</p>
      ) : (
        <ul className={s.cards} data-testid="shared-decisions">
          {item.decisions.map((d, i) => (
            <li key={i} className="card" data-testid="shared-decision">
              <p className={s.head}>
                <strong className={s.name}>{d.record.title}</strong>
                <span className="row tags">
                  <KindBadge kind={d.record.kind} />
                  <CodeTag terms={stalenessTerms} code={d.staleness.label} tone={d.staleness.label === 'stale' ? 'warn' : undefined} />
                </span>
              </p>
              {d.primaryEvidence ? <ul className={s.plain}><Evidence evidence={d.primaryEvidence} /></ul> : null}
              <p><Approval approval={d.approval} /></p>
              {d.replaced.length ? <p className="hint">Replaced {d.replaced.map(r => `“${r.title}”`).join(', ')}.</p> : null}
            </li>
          ))}
        </ul>
      )}
      <h2>Still open ({item.openQuestions.length})</h2>
      {item.openQuestions.length === 0 ? (
        <p className="hint">No open questions.</p>
      ) : (
        <div className="card">
          <ul className={rows.rows} data-testid="shared-questions">
            {item.openQuestions.map((q, i) => (
              <li key={i} className={rows.row}>
                <div className={rows.head}>
                  <div className={rows.text}>
                    <p className={rows.title}>{q.title}</p>
                    <p className={rows.meta}>asked {formatTime(q.recordedAt)}</p>
                  </div>
                  <div className={rows.tags}><KindBadge kind={q.kind} /></div>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

export function SharedPackView({ item, intro }: { item: Pack; intro: ReactNode }) {
  const manifest = item.pack.manifest;
  return (
    <>
      <h1 data-testid="shared-title">Context pack</h1>
      {intro}
      <p className="lede">
        Made {formatTime(manifest.generatedAt)} for {manifest.destination === 'ai' ? 'an AI' : 'a person'}: {manifest.recordCount} records, each with its quoted
        evidence.
      </p>
      <div className="card">
        <h2>Sources it includes ({manifest.included.length})</h2>
        {manifest.included.length ? (
          <ul className={rows.rows} data-testid="shared-pack-sources">
            {manifest.included.map((entry, i) => <li key={i} className={`${rows.row} ${rows.title}`}>{entry.title ?? 'A source'}</li>)}
          </ul>
        ) : (
          <p className="hint">None.</p>
        )}
      </div>
      <div className="card">
        <h2>The pack</h2>
        {/* It scrolls when long, so it takes the keyboard's focus too (axe: scrollable-region-focusable). */}
        <pre className={`snapshot ${s.pack}`} tabIndex={0} role="region" aria-label="The pack, as Markdown" data-testid="shared-pack-markdown">{item.pack.markdown}</pre>
      </div>
    </>
  );
}

/**
 * Says what the item is, for the line above every shared page. A shared source is a conversation when it reads as one,
 * else a document (a file that is not text too; the line under its title names its kind).
 */
export function sharedKindWords(item: SharedItem): string {
  if (item.kind === 'conversation') return item.layout.kind === 'conversation' ? 'a conversation' : 'a document';
  return { story: 'the story of a record', picture: 'the current picture', context_pack: 'a context pack' }[item.kind];
}

