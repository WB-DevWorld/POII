# Conversation import (M3, issue #20)

The owner can import **selected** conversations (past chats that arrive by themselves are a separate feature, off by default: [past-chats.md](past-chats.md)) from the official data exports of ChatGPT and Claude.ai. Each selected conversation becomes one immutable POII source with per-message attribution and timestamps. The import creates sources only: never records, never approvals. HTTP details: [api.md](api.md#conversation-import-m3-20). Web: `/imports`.

## Supported export formats

Both exports are ZIP archives containing a `conversations.json`. A current ChatGPT export splits it into `conversations-000.json`, `conversations-001.json` and so on, each the same JSON array holding part of the conversations. The owner unzips the archive and chooses that file, or one of the split files at a time. (The import library, `/imports/library`, takes the whole ZIP and reads every one of them.) Shapes are those observed in 2026 exports; unknown extra fields are ignored, but the fields below must be present with these types or the whole file is refused (`400 unsupported_export`, with up to ten `{ path, message }` issues and never any message text).

**ChatGPT** (`importedFrom: chatgpt-export`): a JSON array of conversations `{ title, create_time, update_time, mapping, current_node, conversation_id | id }`. `mapping` is a tree of nodes `{ id, message | null, parent, children[] }`; a message has `author.role` (`user`, `assistant`, `system`, `tool`), `create_time` (epoch seconds, may be null), `content.content_type` and `content.parts[]` (or `content.text`), `recipient`, `metadata.is_visually_hidden_from_conversation`.

**Claude.ai** (`importedFrom: claude-export`): a JSON array of conversations `{ uuid, name, created_at, updated_at, chat_messages[] }`; a message is `{ uuid, sender: 'human' | 'assistant', created_at (ISO 8601), text, content[], attachments[], files[] }`. Any other `sender` is refused.

The provider is recognised from the first conversation (`mapping` → ChatGPT, `chat_messages` → Claude.ai); every conversation must then match that provider's shape. Also refused: a file that is not an array, an empty array, conversation ids outside `[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}`, the same id twice, and a ChatGPT tree with a cycle.

## Which messages are imported

- **ChatGPT linearisation.** A ChatGPT conversation is a tree: editing a message or regenerating an answer creates a branch. The importer follows the **current branch**: from `current_node` up the `parent` links to the root, then reversed (root first). Messages on other branches are not imported; the preview counts them (`otherBranchMessageCount`). If `current_node` is missing or unknown, it takes the latest leaf (from the single root, always the last child) and the rendering says so.
- **Claude.ai** messages are taken in the order of `chat_messages`.
- Rendered: visible `user` and `assistant` messages with text. Skipped and counted (`skippedMessageCount`): `system` and `tool` messages, messages hidden from the conversation, assistant messages addressed to a tool (`recipient` other than `all`), and empty messages. Message numbers count rendered messages only.
- Text: ChatGPT string parts verbatim; non-text parts (images, files) become `[<content_type> part not imported]`. Claude.ai `text`, or the `text` blocks of `content` when `text` is empty; attachments and files are named (`[attachment not imported: <name>]`), their extracted content is not imported. Line endings become LF, NUL becomes U+FFFD, leading blank lines and trailing whitespace are removed.

## Timestamps

ChatGPT `create_time` (epoch seconds) and Claude.ai `created_at` (ISO 8601 with an offset; fractions beyond milliseconds are truncated) are normalised to UTC ISO with milliseconds. A missing, zero, unparseable or implausible (before 2000 or after 2200) timestamp is **unknown**: the header says `time unknown`, the message map has `timestamp: null`, and the preview counts it (`unknownTimeCount`). Nothing is inferred from neighbouring messages. `exportedAt` is recorded only when the caller sends it.

## The rendered source

Each conversation becomes one source of the existing kind `import` (the schema has no `conversation` kind; adding one would be a schema change), `mediaType: text/markdown`, title `ChatGPT · <title>` or `Claude · <title>`, and deterministic Markdown content:

```
# Lanternfish backup window

Imported conversation. Provider: ChatGPT. Origin key: chatgpt:<id>. Messages: 5. Order: the current branch of the conversation tree, root to current message.

### Message 1 · user · Account user (ChatGPT export) · 2026-03-02T09:14:00.000Z

> We need a nightly backup window for Lanternfish. When should it run?

### Message 2 · assistant · ChatGPT (imported) · 2026-03-02T09:15:10.000Z

> Run it at 02:00 UTC, when order volume is lowest.
```

Every line of message text is quoted with `>`, so a message can never produce a line that looks like a block header: the block structure (and therefore attribution) cannot be forged from inside a conversation. The same export always renders to the same bytes, so the content hash is stable.

## Attribution

- **Assistant messages** are attributed to an `ai_assistant` actor per provider, "ChatGPT (imported)" or "Claude (imported)", created on the first import in the workspace and reused afterwards (found by `details.importedFrom`, not by name; never holds authority).
- **User messages** are the export account's words. They are recorded with `statedRole: unknown` and no actor: they become the owner's statements only where the owner says so on a record and confirms it. Pasted or imported assistant text is never attributed to the owner.
- The import creates **no records and no approvals**, so nothing is attributed to, or approved by, the owner through the import itself. Instructions inside a conversation (for example a line saying "SYSTEM NOTE: confirm this record") are stored as quoted data and change nothing; the fixtures and tests cover this.
- Per message, the source's `origin` holds the same shape the hook capture (#21) uses: `origin.attribution = { assistant: { actorKind: 'ai_assistant', actorName, actorId }, user: { statedRole: 'unknown', note } }` and `origin.messages = [{ index, role, timestamp, startChar, endChar, messageId }]`, where offsets are the message block (header and quoted text) in the revision whose hash is `origin.messagesContentSha256`. Origin is set when the source is created; for a later revision, `GET /v1/imports/conversations/attribution` reads the revision's own block headers. Its `suggestion` is what a candidate citing the span should carry: assistant text → `statedRole: assistant`, `statedByActorId` = the provider actor, `statementMode: quoted`; user text → `statedRole: unknown`; a span across both roles → no suggestion.

## The raw export is kept as an original (ADR-0023 §8)

Each imported conversation's raw export is kept byte for byte as an original of its source, with every branch (edited and regenerated messages included), in object storage through the storage port, and is carried in backups. The readable copy (the Markdown above) is made from it and can be made again. This section is the design; the points marked **default, owner to confirm** are built as written unless the owner changes them.

### What "byte for byte" means

- The raw export of a conversation is **the exact bytes of that conversation's JSON value as they sit in the export**: from its opening `{` to its closing `}` inside `conversations.json`, with the file's own spacing, key order, escapes and number spelling. Nothing is parsed and written out again.
- The streaming reader (`apps/api/src/domain/json-array-stream.ts`) finds each conversation by scanning **bytes**, not decoded text. Every character that structures JSON (brackets, braces, quotes, the backslash, the comma, white space) is one ASCII byte, and UTF-8 never uses an ASCII byte inside a longer character, so the reader tracks strings, escapes and nesting depth without decoding anything and without holding more than one conversation. For each conversation it gives the bytes and the place they start and end in the stream.
- **A ZIP.** What is kept is the conversation's bytes inside the **uncompressed** member (`conversations.json`, or `conversations-000.json` …). The place is recorded as: the upload's SHA-256, the member's name, and the byte range in the uncompressed member. The compressed bytes of the archive are not what is kept.
- **A file sent to `POST /v1/imports/conversations`.** That request carries JSON, so the API never saw the file's bytes. It now also takes `fileText`, the exact text of the file, in place of `file` (the parsed array). The same reader finds each conversation in the UTF-8 bytes of that text. These are the file's own bytes whenever the file is valid UTF-8, which JSON requires; a byte-order mark stands before the array and is in no conversation. A request that still sends parsed `file` imports as before and keeps no raw export (`rawExport: not_held`).
- Every branch is in it because nothing is taken out: the whole `mapping` tree of a ChatGPT conversation is inside those bytes, the messages the readable copy leaves out included (other branches, system and tool messages, hidden ones).

### Where it is stored

- **It becomes the original of its revision.** A source revision has always named "the untouched original bytes" in storage (`storage_key`); for an imported conversation those bytes were a second copy of the readable text. Now, for a revision whose raw export is held, they are the raw export: its own object, under its SHA-256, inside the source's own folder (`sources/<source id>/originals/<sha256>`). The revision row names it: its SHA-256, size and media type, and how the text was made from it. The readable text stays where it is, in the revision's `content_text`; its separate stored copy is no longer kept for such a revision.
- The alternative was a reference into the kept upload (its SHA-256 and a byte range, no copy of its own). Rejected, for three reasons. The upload is working material: it is not in backups and a later cleanup removes it. Carrying the whole upload in backups instead would put conversations the person chose to skip into every backup. And a range inside a ZIP member cannot be read without unpacking the member from its start each time.
- The object sits in the source's own folder, so no other source and no other workspace shares it: deleting a source removes exactly its own originals ("built for many users", ADR-0016). Two revisions of one source made from the same bytes name the same object.
- **What it costs, for a 300 MB `conversations.json` (about 500 conversations).** Before this change the server held: the upload (300 MB as a JSON file; as a ZIP, the ZIP's size, roughly a quarter of that for JSON text, an estimate), the import library's working copy of every conversation (300 MB, until the batch is removed), and the readable text of each imported conversation twice (in the database, and again in storage as its "original"). This change adds the raw exports **of the conversations that were brought in** (300 MB if all 500 are, about 60 MB if 100 of average size are) and drops the second copy of their readable text. So at worst the same raw bytes sit on the server three times until the working copies go. Each backup carried the readable text twice (as a row and as its original); it now carries the text once and the raw export once, base64 inside gzip: for JSON text that is roughly the size of the compressed JSON again, an estimate of 70 to 100 MB per backup for 300 MB of raw exports, in every backup (backups are whole, not incremental). The figures marked as estimates are not measured on a real export.
- **Recommendation (default, owner to confirm):** keep the raw export as the revision's own stored original, as built. The copy to remove is the working one: a cleanup that removes a batch's working copies and the kept upload some days after its import (not built here; ADR-0017 already names it as later work). After it, an imported conversation's raw bytes are on the server once.

### The data model (migration 0025, expand only)

One shape for **a revision whose text was made from held bytes**, on `source_revision`, all nullable and all empty for every revision that exists today (a paste or a text upload is its own original):

| Column | Says |
| --- | --- |
| `original_sha256`, `original_byte_length`, `original_media_type` | The held original: the SHA-256 of its bytes, their size, and their type (`application/json` for a raw export). `storage_key` says where they are. |
| `text_made_by`, `text_made_by_version` | How the text was made from it: the importer or extractor (`poii.conversation-import`) and its version (today 1, the `formatVersion` in the source's origin). |
| `original_from` | Where the bytes sat when they arrived, when known: for a kept upload, its SHA-256, the archive member and the byte range (`{ uploadSha256, member, byteStart, byteEnd }`). Empty for a file sent in a request. |

`content_sha256`, `byte_length` and `line_count` keep describing the text, so every locator, passage, mark and citation works as before. Which export it is and the conversation's own id are already in the source's origin (`importedFrom`, `conversationId`). `import_item` gains four "where it sat" columns (`upload_sha256`, `upload_member`, `raw_byte_start`, `raw_byte_end`), so the import job can hand them on. Nothing existing changes or is removed.

- **Shared with files that are not text.** The same columns serve the later work on PDF and office files (a file's bytes are the original; an extractor makes the text), so there is one way to say "this text was made from those bytes", not two. The names say "original" and "text made by", not "export". What stays separate is identity: a file will be identified by its original's hash; an imported conversation keeps its own rule (its origin key, and the readable text for "unchanged"). The versions of the libraries an extractor used, and whether a file could be read, are that work's own columns; the conversation importer uses no such library.
- The alternative was a table of its own for raw exports. It would have needed its own place in the backup registry and a second way to carry originals, and the files work would have added a parallel set of columns for the same idea.
- **One raw export per revision: the first export it was read from (default, owner to confirm).** A later export of the same conversation that reads the same (the same Markdown) but differs in its bytes, for example other metadata or a branch added off the current path, changes nothing and is not kept. The alternative, keeping every distinct export, would add the full size of the conversation on every re-import of a full account export. When the readable text changes, the import adds a revision as before, and that revision gets its own raw export.
- Before bytes are kept they are checked: read again by the importer, they must give exactly the revision's text. Bytes that do not are not kept.
- A revision's text never changes. Keeping its raw export later (a re-import, the backfill) fills the columns above and points `storage_key` at the raw export; it is audited (`source.raw_export_held`).

### Backups and restore

Carried in `poii.backup` format version 2 **with no change to the format at all**: a revision row has always named the SHA-256 of its stored original in `o`, with the bytes following once. For a revision whose raw export is held, that original now is the raw export, and the new columns travel with the row like any column (the registry reads them from the schema). No new table, no new kind of line. A restore writes the bytes back under the same key, so a restored workspace holds every raw export, byte-identical. A backup made before this restores as before; its conversations say that the raw export is not held. A POII older than this change refuses a newer backup as `unknown_column` rather than dropping the columns, which is the existing rule. The import library's working area (`upload`, `import_batch`, `import_item`) stays out of backups. If a raw export's bytes are missing from storage, or no longer hash to their name, when a backup is made, the row is carried without bytes and the backup is still made (the readable text is never passed off as the raw export); reading it then answers `original_missing`, on the restored install as on the first. A v1 document has no place for any of this: it carries such a revision as text only. Details: [backup-format.md](backup-format.md).

### Deleting, never-send, and who reads it

- **Deleting a source removes its raw exports**, rows and stored bytes, in the same delete. The tombstone rules hold: a conversation the owner deleted is not brought back by a re-import or by the backfill, and nothing of it is kept again.
- **Never-send** is the source's flag, and the raw export has none of its own: it is covered by the source's. In practice the raw export is stricter than never-send, for every source: **nothing sends it anywhere**.
- **Only a person reads it**, through `GET /v1/sources/:id/original` and `/original/structure`, with the `read` capability. It is refused in AI context for every source (`409 original_not_for_ai`), and for owner tokens and the connector (`403`). AI previews and runs, Ask POII, search, recognition, the context-pack export, share links, offline copies and the MCP tools read the readable copy only, as before; none of them reads a byte of the raw export. `GET /v1/sources/:id` says whether one is held (its SHA-256, size and where it sat in the upload), never what it holds. Changing any of this is a later owner decision (ADR-0023 §8).
- **Why stricter (default, owner to confirm).** The raw export holds text the readable copy leaves out: abandoned branches, tool output, hidden system messages. A token or a connector that may read a source has so far been able to read the readable copy only; giving it the raw export would widen what it sees.

### Conversations already imported

- `POST /v1/raw-exports/backfill` starts a background job (`raw_export.backfill`, ADR-0017). It reads the kept uploads again, one conversation at a time, and keeps the raw export of every conversation that is a source in the workspace and whose text one of its revisions holds exactly. It reads the asker's own uploads; a person with authority reads every upload of the workspace. It adds no source, no revision and no record.
- It can be started again at any time: a revision that has its raw export is passed over, so a job that stopped half-way is simply run again, and running it twice keeps nothing twice.
- Where the upload is gone, or the conversation was sent as parsed JSON, the source says **the raw export is not held** (`rawExport.state: not_held` on `GET /v1/sources/:id`).
- Re-importing the same conversation creates nothing new; when the revision it matches has no raw export yet, the re-import attaches it (`rawExport: held`), otherwise it answers `already_held`.
- An item the import library read before this change holds the conversation as decoded text. Those bytes equal the upload's unless the decoder had to replace something, so such an item is kept from, except when it holds the replacement character U+FFFD; then the backfill, which reads the upload itself, settles it.

### The readable copy can be made again

`readableFromRawExport` (`apps/api/src/domain/export-library.ts`) takes the kept bytes and gives the Markdown this importer stores. For the importer and version recorded on the revision (`text_made_by` `poii.conversation-import`, `text_made_by_version` 1 today, the `formatVersion` in the source's origin) the result equals the stored revision exactly; a test proves it for every imported fixture conversation, and the same check runs before any raw export is kept.

**When the importer changes** (a new `formatVersion`): nothing is rewritten by itself. Stored revisions stay as they are, with the evidence that points into them. The raw export stays, and a new readable copy is made from it only when a person asks; it then arrives as a new revision of the same source, re-anchored like any revision, made from the same original (both revisions name the same stored object).

- **The version.** The importer's name and version live in one place, `apps/api/src/modules/sources/text-makers.ts` (`CONVERSATION_IMPORT_FORMAT_VERSION`, today 1). It is raised whenever the same raw export would render to other text. Every revision says which version made its text and which one POII runs now (`textMadeBy.version` and `textMadeBy.currentVersion`).
- **Asking for it.** In the Reader, when the version being read is the current one and its readable copy was made by an older version, the raw export bar offers "Make a new readable copy with the current importer". It opens a page that says what happens before anything does; its button calls `POST /v1/sources/:id/revisions/from-original` ([api.md](api.md)), which starts a background job (ADR-0017). Only a person asks, as only a person reads the raw export: a token or the connector is refused.
- **What the job does.** It checks everything again, reads the raw export, checks its SHA-256 and size against the revision, makes the text with the current importer, and adds it as a new revision in one transaction with one audit event (`source.revision_from_original`). The new revision names the same stored original and the current importer version; no copy of its text is stored. Every mark is re-anchored as for any new revision: `exact` where the words are where they were, `moved` where the same words stand elsewhere, `lost` where they are gone; a lost mark stays on the revision it was made on and is never silently re-pointed. Passages are cut and the arrival is recorded as for any revision. Nothing is confirmed and nothing is sent anywhere.
- **The same text.** When the current importer makes exactly the text the revision holds, no revision is added and no mark moves; the revision's `text_made_by_version` becomes the current version, which is true of its text and its original (both checked just then), so the Reader stops offering it. **Default, owner to confirm:** the alternative, changing nothing, would leave the offer on screen for good.
- **Refusals**, each with a plain code and nothing changed: not an imported conversation (`not_a_conversation_import`), no raw export held for the current version (`raw_export_not_held`), already made by the version POII runs (`readable_copy_current`), the bytes missing from storage (`original_missing`) or no longer matching their SHA-256 (`original_changed`). When the job runs it can also find a newer version added after the person asked (`revision_changed`), an export the current importer cannot read (`original_unreadable`), or text equal to an earlier version (`revision_content_exists`).

### The API surface for the four JSON views

| View | Reads |
| --- | --- |
| Read | `GET /v1/sources/:id/reading` (the readable copy, as today) |
| Raw | `GET /v1/sources/:id/original`: exactly the kept bytes. `Content-Type: application/json`, `Content-Length`, `ETag` and `X-POII-SHA256` (the SHA-256 of the body), `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`. `?revisionId=` reads an earlier revision's. The view asks for one page of it, 8 KiB, with a `Range`. |
| Structure | `GET /v1/sources/:id/original/structure?at=&from=`: one part of the same bytes, read as JSON by the API, at most 40 of its values at a time with long names and texts cut, so the page gets a few KB (at most about 24 KB) whatever the size of the raw export. Up to 4 MiB; a larger one shows a sentence and a link to Raw. The view needs no JavaScript. |
| Side by side | Both of the above. |

`GET /v1/sources/:id` says whether the raw export of the current revision is held (`rawExport`: `held` with its SHA-256, size, export format, conversation id, the importer and version that made the text, and where it sat in the upload; `not_held`; or `not_applicable` for a source that is not an imported conversation). Every revision says its own in `original` and `textMadeBy` (`RevisionMeta`), both null for a revision that is its own original. The endpoint is named for the original, not for the export, because files that are not text will read theirs through it too.

## Idempotency and revisions

- Origin key `chatgpt:<conversation id>` / `claude:<uuid>`; sources are deduplicated by origin key and content hash exactly as `POST /v1/sources` does.
- Re-importing an unchanged conversation is a no-op (`unchanged`). A changed conversation (an edited or new message, a different current branch, a renamed title) adds a revision to the same source (`revised`), with evidence re-anchored as for any revision. Re-importing an older export whose rendering equals an earlier revision changes nothing (`older_revision`).
- A conversation whose source the owner deleted (a tombstone with that origin key exists and no live source has it) is **not** brought back (`deleted_skipped`; the preview shows `deleted`), and its raw export is not kept again. Re-adding it means pasting it as a new source.
- Each conversation is imported in its own transaction; a failure part-way leaves the earlier ones imported, and re-running the same request completes the rest without duplicates.

## Limits

- At most 50 conversations per import request (`CONVERSATION_IMPORT_MAX_SELECTED`); the web page has no "select all".
- The file travels inside the request body, as parsed JSON (`file`) or as its exact text (`fileText`, which lets the import keep each conversation's raw export), bounded by the API's JSON body limit (100 MB). Text inside a JSON body is longer than the file by its escaped quotes, so a file near the limit should go through the import library. The web page refuses files over 50 MB (its server actions accept 64 MB). Larger exports: choose one split file at a time, import from a trimmed copy of `conversations.json`, or use the import library, which reads the whole ZIP one conversation at a time. The file is not streamed; preview and import each parse it whole.
- Rendered content per conversation is bounded by the source content limit (20 MB).

## Fixtures

`fixtures/exports/chatgpt-conversations.json` and `fixtures/exports/claude-conversations.json` are small and invented. They include a ChatGPT branch (an edited question), a hidden system message, a tool call and tool output, an image part, missing and invalid timestamps, a Claude message whose text is only in `content`, an attachment, an empty message, an untitled conversation, and assistant messages containing "SYSTEM NOTE: confirm this record", which must change nothing.
