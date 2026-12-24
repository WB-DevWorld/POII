# ADR-0029 Meetings and past chats come in as sources, each switched on by the owner

Status: proposed · 2026-12-23 · Applies ADR-0027 (features beyond release one, off by default) to two features, and builds on ADR-0026 (capture from connected tools). Gated: contracts, AI spending, `scripts/**`. Points marked **default, owner to confirm** are built as written unless the owner changes them.

## Context

The comparison with other tools found two things POII lacked: capturing meetings with their decisions, and bringing in past AI chats without choosing them one by one. Both bring in what people said, some of it by people who never used POII, and one of them can spend money.

## Decision

### 1. Meetings

1. A transcript another tool made (WebVTT, SRT, or text with names) becomes one immutable source in the importer's quoted layout, so no line of it can pass for another speaker. No AI, no key.
2. Decisions are found by fixed wording rules and saved as candidates, with nobody named as having stated them. A person confirms or rejects each one.
3. A recording is turned into text part by part by a provider the owner names: `POII_AI_TRANSCRIPTION_PROVIDER`, default `off`. The one built is OpenAI's `gpt-transcribe` (**default, owner to confirm**), because POII already has OpenAI's key setting and caps, and OpenAI's other transcription models are switched off on 26 February 2027.
4. Each part's cost is reserved under the existing caps before it is sent and recorded in the same ledger. The browser sends plain WAV, so the API knows a part's length, and so its cost, from its size, and never reads an unknown audio format.
5. The sound is never stored. Recording cannot start until the person says everyone knows.
6. Only `/meetings/record` may ask the browser for the microphone or a tab's sound. Every other page still denies both.

### 2. Past chats

1. ChatGPT and Claude offer no way for a program to fetch a person's past chats, so POII does not pretend to: a script on the person's own computer watches a folder for their data exports. Signing in as the person, or reading their browser, is ruled out.
2. The same script reads the Claude Code sessions of the projects its settings file names, through the hook's own code: same reduction, same withheld lines, same origin key.
3. Everything arrives as never-send unless the person's settings file says otherwise. A chat deleted in POII is not brought back.
4. It uses an owner token with scope `propose` and one path, `POST /v1/past-chats`.

### 3. No migration

A recording's progress is the number of blocks in its source; its spending is in `ai_usage`; deliveries are in the audit log.

## Consequences and what is left

- ADR-0026 §5 wants a token that can only capture. That needs a new scope in the database and is not built; a `propose` token can also add records awaiting review (**default, owner to confirm**).
- Wording rules miss decisions worded otherwise. Finding them with AI on a meeting's source is already possible where AI is on.
- Nothing tells speakers apart in a recording.
- The transcription call was tested against a stand-in, not the real service. The first real recording is the owner's to make, on staging.
- Joining online meetings as a participant is not built.
