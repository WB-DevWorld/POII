# Meetings

A meeting becomes a source in POII, and the sentences worded as decisions become candidates for a person to confirm or reject. Decision: [ADR-0029](adr/0029-meetings-and-past-chats.md). HTTP: [api.md](api.md#meetings-adr-0029).

| What | Setting | Needs | Costs |
| --- | --- | --- | --- |
| Bring in a transcript | `POII_MEETINGS_ENABLED=true` | nothing else | nothing |
| Record, or use a recording | also `POII_AI_TRANSCRIPTION_PROVIDER=openai`, `POII_AI_ENABLED=true` and `OPENAI_API_KEY` | an OpenAI account | about $0.27 an hour |

All of it is off by default. A wrong value stops the API from starting.

## Transcripts

`/meetings` takes a `.vtt`, `.srt` or text file from Zoom, Teams, Google Meet, Otter or another tool, or pasted text. Speakers keep the names the tool gave them; that says who the tool heard, never who approved anything. A clock time is shown only when the person gives the start time.

Decisions are found by fixed wording rules ("we decided", "we agreed" and the like), not by AI, so a decision worded another way is missed. At most 20 are proposed at a time.

## Recordings

`/meetings/record` records the microphone, and the sound of a browser tab if asked, or reads a recording the person has. The browser turns the sound into parts of about a minute and sends them one by one.

- **Notice.** The page says who receives the sound and what it costs, and does not start until the person ticks that everyone in the meeting knows. That tick is stored with the source. POII does not tell the others itself.
- **The sound is not kept** by POII. It goes to the provider, whose own terms on keeping data apply.
- **Spending** counts against the provider's monthly and daily caps like every other AI call: the cost is reserved before a part is sent, and a part that would go over a cap is refused. A meeting is limited to `POII_AI_TRANSCRIPTION_MAX_MINUTES` (default 120).
- **Speakers are not told apart**; the text can be wrong. Both are said in the source.
- **"Never send to AI"** on a recording covers the finished text. The sound itself still goes to the provider: that is what turns it into text.
- If a part fails, it is tried again; after that the page keeps what is left until it is closed.

The model is `gpt-transcribe` (`POII_AI_TRANSCRIPTION_MODEL`). Price and limits were read on 23 December 2026 from OpenAI's pages for [the model](https://developers.openai.com/api/docs/models/gpt-transcribe) and [speech to text](https://developers.openai.com/api/docs/guides/speech-to-text). POII has not yet been run against the real service.
