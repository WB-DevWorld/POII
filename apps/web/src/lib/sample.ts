// The short, made-up conversations an empty workspace can try POII on (ADR-0015 §3, ADR-0023 §4: Home). Fictional: no
// real person, project or company. They use the conversation importer's layout, so the reading view shows each as a
// chat. Exactly one suggestion is made with each; the person marks the rest themselves.

/** One sample: the conversation, its title, and the one decision suggested with it (its exact words, and a title). */
export type Sample = { title: string; content: string; decision: string; decisionTitle: string };

// The sample offered first: the everyday chat of the first-use test (docs/first-use-test/sample-conversation.md), word
// for word but for the line under its heading. That line differs on purpose: a participant's own copy of the test's
// conversation is then never taken for this sample ("already imported").
//
// The chat first agrees on Saturday (message 3) and later replaces it by Sunday (message 7). The one suggestion is the
// Saturday date: confirmed, it leaves the best next step, to read on, mark the Sunday date and confirm that it replaces
// Saturday, which is what POII is for. With Sunday suggested, the later decision would already count, and nothing in the
// chat would be left to replace it.
export const PLANT_SALE_DECISION = 'Agreed: the plant sale will be on Saturday 14 June, from 10:00 to 14:00, in the village hall.';

export const PLANT_SALE_SAMPLE: Sample = {
  title: 'Sample: planning a plant sale',
  decision: PLANT_SALE_DECISION,
  decisionTitle: 'Hold the plant sale on Saturday 14 June',
  content: `# Plant sale planning

A short, made-up conversation to try POII on. Every name, place and date in it is invented.

### Message 1 · user · Mira · 2026-03-03T18:02:00.000Z

> Hi! I help run the Willowbank Garden Club. We want to hold a plant sale this spring and I would like to get the plan straight. Can you help me think it through?

### Message 2 · assistant · Assistant · 2026-03-03T18:02:40.000Z

> Of course. A plant sale usually needs four things settled: the day, the place, who looks after the stalls, and how the money is handled. Which of those do you already know?

### Message 3 · user · Mira · 2026-03-03T18:05:10.000Z

> We have the village hall. Tomas thinks Saturday is best because most people are free. Ines would rather keep Sunday for the tea stall. We talked it over at the meeting tonight.
>
> ${PLANT_SALE_DECISION}
>
> Open question: who will bring the cash box?

### Message 4 · assistant · Assistant · 2026-03-03T18:05:50.000Z

> Good. Then a notice with the day, the hours and the hall should go out early. Would you like a short wording for the notice board?

### Message 5 · user · Mira · 2026-03-03T18:07:30.000Z

> Yes please, something friendly and short.

### Message 6 · assistant · Assistant · 2026-03-03T18:08:00.000Z

> "Willowbank Garden Club plant sale: Saturday 14 June, 10:00 to 14:00, village hall. Seedlings, cuttings and tea. Everyone welcome."

### Message 7 · user · Mira · 2026-03-17T19:40:00.000Z

> Bad news. The village hall has told us it is already booked on Saturday 14 June. They can give us the same hours on the Sunday.
>
> Change of plan: the plant sale moves to Sunday 15 June, from 10:00 to 14:00, in the village hall. This replaces the Saturday date.
>
> Tomas will move the tea stall to the porch so Ines can still run it.

### Message 8 · assistant · Assistant · 2026-03-17T19:40:45.000Z

> Understood. The notice should now say Sunday 15 June, and anyone who has already seen the Saturday date should be told about the change.
`,
};

// The other sample, offered second and more quietly: choosing a time for a nightly backup.
export const SAMPLE_TITLE = 'Sample: choosing a backup time';

export const SAMPLE_DECISION = 'Agreed: we run the nightly backup at 02:30 UTC.';
export const SAMPLE_QUESTION = 'Open question: who checks that the backup actually worked?';

export const SAMPLE_CONVERSATION = [
  `# ${SAMPLE_TITLE}`,
  '',
  'A short, made-up conversation to try POII on. Nothing in it is real.',
  '',
  '### Message 1 · user · Sample person · 2026-01-12T09:00:00.000Z',
  '',
  '> We need to pick a time for the nightly backup of the order database. Any ideas?',
  '',
  '### Message 2 · assistant · Sample assistant · 2026-01-12T09:00:30.000Z',
  '',
  '> Order volume is lowest between 02:00 and 04:00 UTC. A backup at 02:30 UTC would finish well before the morning peak.',
  '',
  '### Message 3 · user · Sample person · 2026-01-12T09:02:00.000Z',
  '',
  `> ${SAMPLE_DECISION}`,
  '>',
  `> ${SAMPLE_QUESTION}`,
  '',
].join('\n');

export const BACKUP_SAMPLE: Sample = {
  title: SAMPLE_TITLE,
  decision: SAMPLE_DECISION,
  decisionTitle: 'Run the nightly backup at 02:30 UTC',
  content: SAMPLE_CONVERSATION,
};

/** The value of the second sample's button (`sample`); a form sent without it brings in the first. */
export const BACKUP_SAMPLE_VALUE = 'backup';

/** Where the sample's suggested decision stands in it. */
export function sampleSpan(sample: Sample): { startChar: number; endChar: number } {
  const startChar = sample.content.indexOf(sample.decision);
  if (startChar < 0) throw new Error(`The sample does not contain: ${sample.decision}`);
  return { startChar, endChar: startChar + sample.decision.length };
}
