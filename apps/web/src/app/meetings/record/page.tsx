import type { Metadata } from 'next';
import type { MeetingStatus } from '@poii/contracts';
import { Crumbs } from '@/components/Crumbs';
import { ProblemNotice } from '@/components/ProblemNotice';
import { SwitchedOff } from '@/components/SwitchedOff';
import { apiTry } from '@/lib/api';
import { Recorder } from './Recorder';

export const metadata: Metadata = { title: 'Record a meeting' };

// ADR-0029. The only page allowed to ask for the microphone or a tab's sound (next.config.ts, RECORDING_FEATURES), so
// links to it are full page loads: the permission comes with the page's own response.
export default async function RecordPage() {
  const status = await apiTry<MeetingStatus>('/v1/meetings/status');
  if (!status.ok && status.problem.status === 404) return <SwitchedOff title="Meetings" />;
  return (
    <section>
      <Crumbs trail={[{ href: '/imports', label: 'Import' }, { href: '/meetings', label: 'Bring in a meeting' }]} />
      <h1>Record a meeting</h1>
      <p className="lede" data-testid="page-purpose">
        Record here or choose a recording you have, and POII keeps the text of what was said as a source. The sound is not kept.
      </p>
      {!status.ok ? <ProblemNotice problem={status.problem} />
        : status.data.recording.available ? (
          <>
            <Recorder recording={status.data.recording} />
            <noscript><p className="notice warn">Recording needs JavaScript. You can bring in a transcript without it.</p></noscript>
          </>
        ) : <p className="notice" data-testid="recording-off">{status.data.recording.reason}</p>}
    </section>
  );
}
