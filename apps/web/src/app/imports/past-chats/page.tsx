import type { Metadata } from 'next';
import type { PastChatOutcome, PastChatsRuns } from '@poii/contracts';
import { Crumbs } from '@/components/Crumbs';
import { ProblemNotice } from '@/components/ProblemNotice';
import { SwitchedOff } from '@/components/SwitchedOff';
import { TechnicalDetails } from '@/components/TechnicalDetails';
import { apiTry } from '@/lib/api';
import { formatTime } from '@/lib/format';

export const metadata: Metadata = { title: 'Past chats' };

const TOOLS = { chatgpt: 'ChatGPT', claude: 'Claude', claude_code: 'Claude Code' } as const;
const WORDS: Record<PastChatOutcome, string> = {
  created: 'new', revised: 'updated', unchanged: 'already here', older: 'older than what is here', deleted_skipped: 'left out, deleted in POII',
  duplicate_content: 'already here under another name', unreadable: 'could not be read', left_to_hook: 'left to the Claude Code hook',
};
const inWords = (counts: PastChatsRuns['runs'][number]['counts']) =>
  Object.entries(counts).map(([outcome, n]) => `${n} ${WORDS[outcome as PastChatOutcome]}`).join(', ');

// ADR-0029: the chats arrive by themselves from the person's own computer; this page says how, and what arrived.
export default async function PastChatsPage() {
  const runs = await apiTry<PastChatsRuns>('/v1/past-chats/runs');
  if (!runs.ok && runs.problem.status === 404) return <SwitchedOff title="Past chats" />;
  return (
    <section>
      <Crumbs trail={[{ href: '/imports', label: 'Import' }]} />
      <h1>Past chats</h1>
      <p className="lede" data-testid="page-purpose">
        A small program on your own computer brings your past ChatGPT, Claude and Claude Code chats into POII, and keeps looking for new ones.
      </p>
      <div className="card">
        <h2>How it works</h2>
        <ul>
          <li>
            <strong>ChatGPT and Claude:</strong> neither lets a program fetch your chats. Ask for your data export in their settings and save the
            file in the folder you chose. The program does the rest.
          </li>
          <li><strong>Claude Code:</strong> it reads the sessions of the projects you name. Lines that look like passwords or keys are left out.</li>
          <li>Every chat is kept unchanged and marked “never send to AI”, unless you chose otherwise. Nothing becomes a record until you mark it.</li>
        </ul>
        <TechnicalDetails testId="past-chats-setup">
          <p>
            The program is <span className="mono">scripts/poii-past-chats.mjs</span> in the POII repository; its steps are
            in <span className="mono">docs/past-chats.md</span>. It needs a <a href="/tokens">token</a> that may add sources, and Node 24.
          </p>
        </TechnicalDetails>
      </div>
      <h2>What arrived</h2>
      {!runs.ok ? <ProblemNotice problem={runs.problem} />
        : !runs.data.runs.length ? <p data-testid="past-chats-none">Nothing has arrived yet.</p>
        : (
          <ul data-testid="past-chats-runs">
            {runs.data.runs.map(run => (
              <li key={`${run.at}${run.tool}`}>
                {formatTime(run.at)}, {TOOLS[run.tool]}: {inWords(run.counts)}
              </li>
            ))}
          </ul>
        )}
    </section>
  );
}
