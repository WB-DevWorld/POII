// The made-up conversation of the first-use test kit (docs/first-use-test/sample-conversation.md on the kit branch,
// ADR-0015 step 9), copied here as it is so the browser tests bring in exactly what a participant brings in. Every name,
// place and date in it is invented. Message 3 holds the Saturday decision; message 7 replaces it with the Sunday one.
export const PLANT_SALE_FILE = 'Plant sale chat.md';

export const PLANT_SALE_CHAT = `# Plant sale planning

A short, made-up conversation for the first-use test. Every name, place and date in it is invented.

### Message 1 · user · Mira · 2026-03-03T18:02:00.000Z

> Hi! I help run the Willowbank Garden Club. We want to hold a plant sale this spring and I would like to get the plan straight. Can you help me think it through?

### Message 2 · assistant · Assistant · 2026-03-03T18:02:40.000Z

> Of course. A plant sale usually needs four things settled: the day, the place, who looks after the stalls, and how the money is handled. Which of those do you already know?

### Message 3 · user · Mira · 2026-03-03T18:05:10.000Z

> We have the village hall. Tomas thinks Saturday is best because most people are free. Ines would rather keep Sunday for the tea stall. We talked it over at the meeting tonight.
>
> Agreed: the plant sale will be on Saturday 14 June, from 10:00 to 14:00, in the village hall.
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
`;

export const SATURDAY = 'Agreed: the plant sale will be on Saturday 14 June, from 10:00 to 14:00, in the village hall.';
export const SUNDAY =
  'Change of plan: the plant sale moves to Sunday 15 June, from 10:00 to 14:00, in the village hall. This replaces the Saturday date.';
