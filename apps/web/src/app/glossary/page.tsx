import type { Metadata } from 'next';
import { glossary } from '@/lib/labels';
import s from './glossary.module.css';

export const metadata: Metadata = { title: 'Glossary' };

/** Every word the screens use for a POII code, with the code itself (ADR-0014). Generated from lib/labels.ts. */
export default function GlossaryPage() {
  return (
    <section>
      <h1>Glossary</h1>
      {/* One sentence saying what the page is for (ADR-0023 §6). A page to look things up on: it has no action of its
          own. The Code column stays: showing each word's code is this page's purpose. */}
      <p className="lede" data-testid="page-purpose">
        Every word POII shows in place of a code, what it means and the code itself, so you and a program can tell that you mean
        the same thing.
      </p>
      <p className="hint">People see the words. The API, exports and AI agents use the codes, which never change.</p>
      <div className={`card ${s.group}`}>
      <h2>Words used everywhere</h2>
      <dl className={`pairs ${s.words}`}>
        <dt>Source</dt>
        <dd>A chat, document or note added to POII. Its original text is kept unchanged.</dd>
        <dt>Revision</dt>
        <dd>A later version of a source. Earlier revisions are kept.</dd>
        <dt>Record</dt>
        <dd>A fact, requirement, decision or open question, quoting the passages of the sources it rests on.</dd>
        <dt>Passage (evidence)</dt>
        <dd>The exact text of a source that a record quotes. The API calls its position a span.</dd>
        <dt>Awaiting review</dt>
        <dd>Saved, not yet confirmed. The API calls such a record a candidate.</dd>
        <dt>Confirm</dt>
        <dd>A person with authority agrees the record is right. Name and time are recorded (an approval in the API).</dd>
        <dt>Replace</dt>
        <dd>
          A new record takes over from an earlier one once it is confirmed. The earlier record is kept, but stops being current.
          The API calls this supersede.
        </dd>
        <dt>Context pack</dt>
        <dd>An export of records with their quoted evidence, for a colleague or an AI agent to read.</dd>
        <dt>Original, text read from the file</dt>
        <dd>
          A PDF or an office file is kept unchanged as its original, which can be downloaded. What POII quotes, searches and marks is
          the text it read from that file, page by page, sheet by sheet or slide by slide. A passage of a file says where it is:
          page 4, sheet Prices, B2:D9, or slide 7.
        </dd>
        <dt>Never send to AI</dt>
        <dd>A source marked this way, and every record quoting it, is never sent to an AI provider or put in an export for an AI.</dd>
        <dt>Project, folder</dt>
        <dd>
          A way to find sources in Files and folders. Projects sit at the top and folders nest inside them. A source can be filed in
          several, with one home project. Filing it or taking it out never changes the source or its records.
        </dd>
      </dl>
      </div>
      {glossary.map(group => (
        <div key={group.heading} className={`card ${s.group}`}>
          <h2>{group.heading}</h2>
          <p className="hint">
            Field in the API: <span className="mono">{group.field}</span>
          </p>
          <div className="table-wrap">
            {/* The roles are written out: on a phone the rows are drawn as blocks, and some browsers then no longer tell
                assistive tech that this is a table. */}
            <table role="table" className={s.table} data-testid="glossary-table">
              <thead role="rowgroup">
                <tr role="row">
                  <th role="columnheader" scope="col">Shown as</th>
                  <th role="columnheader" scope="col">Meaning</th>
                  <th role="columnheader" scope="col">Code</th>
                </tr>
              </thead>
              <tbody role="rowgroup">
                {Object.entries(group.terms).map(([code, term]) => (
                  <tr role="row" key={code}>
                    <td role="cell">{term.label}</td>
                    <td role="cell">{term.meaning}</td>
                    <td role="cell" className="mono">{code}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ))}
    </section>
  );
}
