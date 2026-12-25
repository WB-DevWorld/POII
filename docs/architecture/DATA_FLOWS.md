# Data flows

How information moves through POII, step by step, and what is checked on the way. Endpoints are in [docs/api.md](../api.md). **VERIFIED** against `main` `ac0db5d`, 2026-12-24; the changes to the API and the contracts up to `5f56648` were read on 2026-12-25 and alter nothing here.

## 1. From a text to a decision

```mermaid
sequenceDiagram
  actor P as Person
  participant W as Web
  participant A as API
  participant D as PostgreSQL
  P->>W: paste, upload or choose from an import
  W->>A: save source, with an idempotency key
  A->>D: source, revision, passages, arrival
  Note over A,D: the same text again returns the existing source
  P->>W: select a passage, mark it
  W->>A: create candidate citing that passage
  P->>W: confirm, with a note
  W->>A: confirm (needs the capability "confirm")
  A->>D: approval, new version, audit event
  Note over D: the record it replaces is no longer current
```

An AI or a token can do the third step. It can never do the fourth.

## 2. Importing a whole export

1. The browser sends the archive in parts of 8 MiB. A dropped connection resumes.
2. A job puts the parts together and checks the size and hash. The original is kept.
3. A job reads the archive and lists every conversation. Nothing is a source yet.
4. The person reads items and chooses.
5. A job imports the chosen ones. Doing it twice creates nothing new.
6. A review queue leads through what arrived.

**PDF and office files cannot be read yet.** The locked-down process that will read them is on `main`, with limits on memory, time and size, but no format is connected to it ([ADR-0025](../adr/0025-files-that-are-not-text.md), `apps/api/src/file-reading/registry.ts`). Details of the export formats: [conversation-import.md](../conversation-import.md).

## 3. Reading

A page in the browser asks the web server. The web server asks the API with the person's session. The budget is two rounds of calls ([page budgets](../quality/page-budgets.md)). The API answers only within the person's workspace. Answers are marked `no-store`. What a person read recently is also kept on the device for offline reading, without never-send material, and is cleared at sign-out.

## 4. Asking an AI

```mermaid
sequenceDiagram
  actor P as Person
  participant A as API
  participant X as Provider
  P->>A: ask, or find decisions
  A->>A: preview: exact text, provider, model, estimated cost
  A->>A: consent: each time, once for a chat, or standing
  A->>A: never-send check, then daily and monthly cap
  A->>X: only what the preview held
  X-->>A: reply
  A->>A: record cost, keep reply 90 days
  A-->>P: answer with citations, and "What was sent"
```

- Any never-send source in the request stops it, before and again at sending.
- At a cap nothing is sent, and the work by hand continues.
- What the provider returns is a candidate.

See [ADR-0007](../adr/0007-ai-execution-port-disclosure-and-caps.md), [ADR-0019](../adr/0019-ai-consent-modes.md) and [ADR-0020](../adr/0020-ask-poii.md).

## 5. An assistant reading POII

Two ways in, with the same eight tools (six read, two propose):

- **On a computer:** the AI client starts `apps/mcp`, which calls the API with an owner token.
- **From Claude or ChatGPT:** the connector, over HTTPS with OAuth. Off unless `POII_CONNECTOR_ENABLED=true`.

Both ask in *AI context*: never-send text is withheld, and the answer says that something was withheld.

## 6. Sharing one item

The owner makes a link to one conversation, decision, picture or pack. The secret is in the address; the database keeps only its SHA-256. A link lasts 30 days unless another date is set. Every view is logged. Never-send material stays out unless the owner includes it for that link. Withdrawing the link works on the next request.

## 7. Leaving POII

| What | Contains | Goes to |
| --- | --- | --- |
| Context pack (Markdown, JSON) | Chosen records with citations, and lists of what was left out or no longer exists | The person |
| Agent instructions | Current decisions as an `AGENTS.md` or `CLAUDE.md` text ([export](../agent-instructions-export.md)) | The person |
| Backup | The workspace and original bytes, compressed. Encrypted with a public key when it leaves the server | The owner, or the bucket |
| Metrics | Counts and times. No text, titles or ids | The monitoring agent |
| Error reports | A fixed list of fields ([what is never sent](../runbooks/error-tracking.md#what-is-never-sent)) | The error tracker, if set |

## 8. Deleting

Deleting a source removes its content and search passages at once and leaves a tombstone. Records that cited it remain and say that the evidence was deleted. Packs and backups made earlier are not changed, so a restore brings deleted things back until they are [deleted again](../runbooks/rollback-and-restore.md#do-deletions-and-never-send-marks-again) ([KI-12](../lessons/KNOWN_ISSUES_AND_TECHNICAL_DEBT.md#ki-12)).
