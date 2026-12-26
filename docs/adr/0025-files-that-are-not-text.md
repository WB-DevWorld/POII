# ADR-0025 Files that are not text: the original is kept, a text layer is read from it, and a passage is addressed by page, sheet or slide

Status: proposed (design only) · 2026-12-06 · Applies ADR-0023 §9 item 4 ("Files that are not text") and its open point 11 (scanned pages). Gated by label: the data model, information policy (what may happen to a file's own bytes, and deletion) and the export format (what a backup carries, one optional field in context packs), all on paper. Nothing is built here; later PRs build it in the order of §11. Points marked **default, owner to confirm** are built as written unless the owner changes them. What the builder could not settle is under "Open questions", each with a recommendation, the alternative and the consequence.

## Context

- **The owner's decision** (ADR-0023 §9 item 4): files that are not text (PDF, office files) keep their original, get a text layer derived from it, and a passage is addressed by page or sheet. The data model is decided before building. Open point 11: a scanned page with no text is kept and shown as "not read", with no OCR in release one.
- **What exists today** (read from `main` `977005c`):
  - A revision is text. `source_revision.content_text` holds it, `content_sha256` is the hash of that text, and the object in storage (`sources/<source>/<revision>`) is the same text as UTF-8 bytes. A locator is `[startChar, endChar)` in that text, with lines, an excerpt and its hash (`apps/api/src/domain/locator.ts`).
  - Everything reads `content_text`: the reading layout (it only names ranges of the text), passages and search, recognition, marks, re-anchoring, AI previews, context packs, share links, offline copies, the connector and Ask POII. Never-send is two flags, `source.ai_allowed` and `record.ai_allowed`.
  - A source is created from a JSON string of at most 20,000,000 characters (`CreateSourceRequest`). The web form accepts `.md`, `.markdown`, `.txt` and `.json` and reads the chosen file as text, so a PDF pushed through it today would be stored as broken text.
  - The import library reads `.md`, `.markdown`, `.txt` and `.text`, and lists PDF and office files under "office files and PDFs (not read yet)".
  - No route serves a source's stored bytes. Only backups read them: each revision row names the SHA-256 of the object under its storage key, and the bytes follow once per SHA-256 (`docs/backup-format.md`).
  - Uploads are resumable up to 4 GiB and stored once under `originals/<sha256>` (ADR-0017). Jobs run one after another inside the API process.
  - The API container has 1 GiB of memory and 1 CPU (`compose.dokploy.yaml`); Node gives itself a heap of about 587 MB there. Measured so far, on a development machine (`docs/release-one-status.md`, the backup runbook): a big import peaks at 469 to 566 MB resident; the scheduled backup, a second process in the same container, at 416 MB.
  - The API image is Node 24 on Alpine, runs as an unprivileged user, and installs its dependencies with `--no-optional`, so a package whose native add-on is an optional dependency arrives without it.
- **Parsing libraries, looked up on 2026-12-06** (npm registry for version, licence and date; the GitHub advisory database for advisories; each project's own documentation):

  | Package | Licence | Latest | Advisories and state | Verdict |
  | --- | --- | --- | --- | --- |
  | `pdfjs-dist` (Mozilla PDF.js) | Apache-2.0 | 6.5.438, 2026-11-01 | Three, each a crafted PDF running script where PDF.js opens it: CVE-2026-16633 (5.6.83 to 6.2.107, fixed 6.2.108), CVE-2024-4367 (fixed 4.2.67), CVE-2018-5158. Needs Node 22.13 or 24. Its only optional dependency is a native canvas, used for drawing, which the image drops. 37.6 MB unpacked. | **Used for PDF text** |
  | `unpdf` | MIT | 2.2.3, 2026-11-26 | None listed. It bundles a build of PDF.js 6.5.438 with no dependencies, 3.1 MB. Its own notes say resource limits are the caller's job. | Alternative (open question 3) |
  | `sax` | BlueOak-1.0.0 | 1.6.1, 2026-07-24 | None listed. No dependencies, 62 KB. Reads XML as a stream; does nothing with entity declarations in a DOCTYPE; an unknown entity fails in strict mode. | **Used for office files** |
  | `yauzl` | MIT | 3.4.0 (already used) | One (3.2.0 only). Checks that every entry unpacks to exactly its declared size. | **Used for office files** |
  | `saxes` | ISC | 6.0.0, 2021 | None listed, but its repository was archived on 2025-12-31. | Not used |
  | `mammoth` (.docx) | BSD-2-Clause | 1.13.1, 2026-12-05 | CVE-2025-11849 (reading files named by a document, fixed 1.11.0). Its documentation says it does no sanitising and may be slow on crafted files. It returns HTML or bare text, with no positions. It loads the document as a tree through `@xmldom/xmldom`, which has about twenty advisories from 2026. | Not used |
  | `xlsx` (SheetJS) | Apache-2.0 | 0.18.5 on npm, 2022 | Two high advisories with no fixed version on npm (CVE-2023-30533, CVE-2024-22363). The fixed 0.20.3 is published only on the vendor's own site, outside what dependency review sees. | Not used |
  | `exceljs` | MIT | 4.4.0, 2023-10 | One old advisory; no release for three years, 671 open issues. | Not used |
  | `fast-xml-parser` | MIT | 5.12.1, 2026-11-13 | Ten advisories in 2026, most about entity expansion and slow patterns. Builds a whole tree. | Not used |
  | `officeparser` | MIT | 8.9.0, 2026-11-18 | None listed. Brings PDF.js, an OCR engine and `@xmldom/xmldom`; 37.9 MB. | Not used |
  | `mupdf` | AGPL-3.0-or-later | 1.28.6 | — | Not used: the licence does not fit a repository whose licence the owner has not decided |

  Native tools (a C or C++ PDF tool, a full office suite, a Java extraction server) are not used: they bring memory-unsafe code or hundreds of megabytes into a 1 GiB container.

## Decision

### 1. What release one reads, and what it keeps without reading

A file is recognised **by its content** (its first bytes and, for office files, the parts list inside), never by its name alone. When the name and the content disagree, the content decides and the screen says so. A file that is not text is never stored as text again.

| Kind | Release one | A passage is addressed by |
| --- | --- | --- |
| PDF that holds text | **Read** | Page |
| Word `.docx`, `.docm` | **Read** | Paragraph, with the heading above it (open question 2) |
| Excel `.xlsx`, `.xlsm` | **Read** | Sheet and cells |
| PowerPoint `.pptx`, `.pptm` | **Read** | Slide; speaker notes as "slide 7, notes" |
| `.csv`, `.tsv` | Read **as text**, as any text file today | Line. No cell addresses in release one (**default, owner to confirm**) |
| A PDF made of pictures of pages (a scan), or single pages like that | **Kept, not read.** No OCR in release one (open point 11 of ADR-0023, **default, owner to confirm**) | — |
| A PDF or office file that needs a password; the old formats `.doc`, `.xls`, `.ppt` (a locked office file and an old one look alike until opened, so they share one state) | **Kept, not read** | — |
| Pictures (`.png`, `.jpg`, `.webp`, `.heic`, `.gif`, `.tiff`) | **Kept, not read** (**default, owner to confirm**; open question 6) | — |
| OpenDocument, `.rtf`, `.epub`, saved e-mails | **Kept, not read** | — |
| Sound, video, archives, programs, anything unknown | **Refused** with a plain message. POII is not a file store (**default, owner to confirm**) | — |

- **What is read inside a file:** body text, tables, headings, lists, footnotes and endnotes, comments, text boxes, slide notes, and hidden sheets (labelled "hidden sheet"). Text a PDF hides (white on white, tiny) is read like any other text and so becomes visible: what an AI could be sent is what the person sees.
- **What is not read, and said so on the file:** text inside pictures, charts, embedded files, headers and footers, tracked deletions, and form fields (**default, owner to confirm**).
- **Spreadsheets:** a formula is never worked out. POII reads the value the file stored for each cell; a formula with no stored value reads "[not calculated]". Numbers are shown as stored, without the sheet's formatting ("4.5", not "€4.50"); dates as ISO dates.
- **A PDF that opens without a password is read**, even when it asks viewers not to copy its text. The person who brought it in holds the file (**default, owner to confirm**).

**States and their words** (ADR-0014: one label per code; the code stays in `data-code`). A file-level state `readState` with a reason `readReason`, and a state per page, sheet or slide.

| Code | Label | What the Reader says |
| --- | --- | --- |
| `read` | Read | "This is the text POII read from the file, page by page. The layout, pictures and formatting are in the original." |
| `read_in_part` | Read in part | "Pages 3 and 7 to 9 hold no text (they may be pictures or blank). POII kept them but did not read them. Nothing on those pages can be found by search or quoted." |
| `not_read` · `no_text` | Not read: no text in it | "This file is made of pictures of pages. POII kept it unchanged but did not read it: it does not read text from pictures yet. It cannot be found by its words or quoted. Download the original to read it." |
| `not_read` · `locked` | Not read: password-protected or old format | "POII kept the file unchanged. It does not open files that need a password, or files in the old Office formats (.doc, .xls, .ppt). Save a copy without a password, or as .docx, .xlsx or .pptx, and bring that in." |
| `not_read` · `damaged` | Not read: damaged | "POII kept the file unchanged but could not read it: it is damaged, or not the kind of file its name says." |
| `not_read` · `too_large` | Not read: too large to read | Names the limit that was passed and the file's own figure. |
| `not_read` · `type_not_read` | Kept, not read | "POII does not read this kind of file yet." |
| `not_read` · `stopped` | Not read: reading was stopped | "Reading took too long or too much memory, so POII stopped. The file is kept unchanged." |

- While the job runs the page says "Reading the file…" and checks again; without JavaScript it offers "Check again" (the existing `JobWatcher`).
- In lists the state is a tag with a word ("Read in part", "Not read"), never a colour alone (ADR-0023 §6).
- A file that was not read can be found by browsing, not by its words: search reads passages, and it has none. The Reader says so.

### 2. The model: the text layer is the revision's text

- **The original bytes are kept unchanged** in storage through the storage port, with their SHA-256, size and media type recorded on the revision. They are the original of that revision.
- **The text layer is the revision's `content_text`.** Every locator, passage, mark, search, recognition level, re-anchoring step and never-send rule keeps working on character offsets in it, unchanged. A file that was not read has an empty text layer.
- **Structure lives in a map, words live in the text.** The text layer holds only text from the file, parts joined by a blank line. Where each page, sheet, slide or heading sits is stored next to it (§3). POII writes no words of its own into the text.
- **Rejected:**
  - *A separate table for the text layer, with evidence pointing at a page and offsets inside it.* Every reader of `content_text` (search, passages, recognition, AI previews, packs, share links, offline copies, the connector, backups) would need a second path, and never-send would have two places to hold.
  - *Page markers written into the text*, as the conversation importer writes message headers. Text from a file could forge them, they would count in search and recognition, and the importer's defence (quoting every line) makes a document unreadable as plain text.
- **On `source_revision`** (new nullable columns; exact names and the migration number are left to the build PR):
  - the original: `original_sha256`, `original_byte_length`, `original_media_type`;
  - how the text was made: the extractor's name and version, and the versions of the libraries it used (§5);
  - `read_state` and `read_reason`.
  - `content_sha256`, `byte_length` and `line_count` keep their meaning: they describe the text. A citation is still verified against the text's hash.
- **A file revision is identified by its original.** Two files that give the same text are still two revisions; two unread files both have empty text and must not be taken for the same file. So for revisions that have an original, the duplicate check and the uniqueness rule use `original_sha256` (with the extractor version), not the text's hash. The index `source_revision_hash_unique` is narrowed to revisions without an original, by expand and contract (ADR-0003).
- **One stored object per distinct original of a source.** Two revisions made from the same bytes (§5) name the same object.
- **The source** keeps kind `upload`; `source.media_type` is the original's type as recognised (`application/pdf`, the three OOXML types). The file's own title, author and dates, when it states them, are kept in `origin` as data and shown under "Technical details"; they never become the title by themselves and are never instructions.
- **Built for many users** (ADR-0016): the new table carries a workspace id and the actor who created the row; every read goes through the one authorisation path.
- **One mechanism with ADR-0023 §8.** A conversation's raw export kept as an original is the same shape: a revision whose text was made from held bytes. The two builds share the columns for the original and for how the text was made; whichever lands first defines them (open question 7).

### 3. Places: page, sheet, slide

**The map** is a new table, `source_revision_part` (name to be confirmed in the build PR), one row per page, sheet, slide, notes block or heading:

- the revision, an ordinal, a kind (`page`, `sheet`, `slide`, `notes`, `heading`), a number, a name (the sheet's name, the heading's words), a level for headings, `[start_char, end_char)` in the text layer, and a state (`read`, `no_text`);
- for a sheet, a compact list that gives each text line its row number and first column. Each filled row is one line; its cells, from the first to the last filled one, are separated by a tab; a tab or line break inside a cell becomes a space. So the cell under any character is its line's row, and its column is the first column plus the tabs before it.
- Pages, sheets and slides lie in order and do not overlap. A part with no text has an empty range.
- The map is written with its revision and never changes. It is carried in backups (§9): it cannot always be made again, because the extractor that made it may be gone.

**On evidence.** The locator (`record_evidence.locator`, `packages/contracts` `Locator`) gains one optional field, `place`, computed from the map whenever a locator is computed or re-anchored, exactly as `startLine` and `endLine` are today. It is never typed by a person or taken from an AI.

| `place` | Shown as |
| --- | --- |
| `{ kind: "page", from: 4, to: 4 }` | "page 4"; "pages 4 to 5" |
| `{ kind: "sheet", sheet: "Prices", range: "B2:D9" }` | "sheet Prices, B2:D9" |
| `{ kind: "slide", from: 7, to: 7, notes: false }` | "slide 7"; "slide 7, notes" |
| `{ kind: "paragraph", from: 12, to: 12, heading: "Pricing" }` | "paragraph 12, under 'Pricing'" |

- Stored on the evidence, so it travels with every citation (context packs, the connector, share links) without a second lookup, and still says "page 4" after the source is deleted and the evidence reads "unavailable".
- A passage may run over several pages or slides. It may not run from one sheet into another: such a span is refused (`invalid_span`), from a person and from an AI alike.
- Text sources have no `place`; nothing changes for them.

### 4. The Reader and citations

- **The Reader shows the text layer, part by part**, each under a plain heading: "Page 4 of 20", "Sheet: Prices", "Slide 7", "Slide 7, notes". A page with no text shows its sentence from §1 in place. Headings of a Word file show as headings.
- **A sheet is shown as a table** whose cells are ranges of the text layer, so selecting cells gives character offsets like any other selection. It is built on the server and works without JavaScript; on a phone it scrolls sideways inside its own box.
- **Long files load part by part**, like long conversations today (ADR-0015 §3), so the reading page stays inside its 100 KB budget; "jump to mark" loads that part.
- **A citation opens the exact place.** Every link that opens a passage today (`?start=&end=`, a mark, a search hit, a pack citation) opens the text layer at those characters, highlighted, under its page, sheet or slide heading, and the citation's own words name the place ("page 4"). Marking from selected text works as on any source.
- **The original is one click away:** "Download the original (PDF, 2.3 MB)" in the Reader's header and in its details panel, which also shows "Original held", the size, and under "Technical details" the SHA-256, the extractor and its version. In release one the original is a download; POII does not draw it in the page (open question 4).
- **Views.** A file that is not text has "Read" (the text layer). It has no "Raw" view: bytes are not text. The original is the download.
- **The reading layout stays a pure function** (`apps/api/src/domain/reading-layout.ts`): it is given the map as well as the text, and still only names ranges of the text.
- Older revisions stay readable with their own map; the Reader says which extractor version read them.

### 5. Same bytes, same extractor, same text; and reading again

- **The extractor's name and version are stored on every revision it makes**, with the exact versions of the libraries it used (for example `poii.pdf-text` 1 with `pdfjs-dist` 6.5.438). The extractor's own rules (how lines, paragraphs and cells become text) are part of its version.
- **Determinism is a test, not a hope.** The same bytes and the same extractor version give the same text and the same map, character for character. Small invented fixture files carry the expected SHA-256 of their text and map. A change that alters any of them, including a dependency update, fails CI until the extractor's version is raised and the new results are reviewed. So a routine dependency update cannot silently move every mark.
- **A newer extractor changes nothing by itself.** Revisions are immutable; nothing is read again on deploy (**default, owner to confirm**).
- **"Read again"** is an action: on one file, by a person who may add a revision; or for every file, started by the owner as a job. It reads the same original with the current extractor:
  - same text and same map: nothing is created; an audit event records that it was checked and with which version;
  - different text or map: a **new revision of the same source, made from the same original**. Evidence is re-anchored by the existing rule (ADR-0005): `exact`, `moved` or `lost`, never silently re-pointed, with `place` computed again. A lost passage keeps its old revision and offsets and still opens there.
- **The original never changes.** Its SHA-256 is checked each time it is read; a mismatch stops the job and is reported.
- **A restore reads nothing again.** The text and the map come from the backup, so a restored workspace is identical even when the extractor has changed since.
- **Bringing in a new version of the file** (other bytes) is the existing "add a revision": a new original, a new text layer, evidence re-anchored.

### 6. Recognition and duplicates (ADR-0015 §6)

- **Level 1, the same bytes:** the same `original_sha256` in the workspace is the same file. Nothing new is created, the arrival is recorded, and a never-send arrival tightens the existing source, as today. The check runs before any reading.
- **Level 2, the same text after normalisation:** `normalised_sha256` of the text layer, unchanged. Two different files with the same text are shown as "same text, another file". Nothing is merged.
- **Level 4, overlapping passages:** unchanged, on the passages of the text layer. A passage never crosses a page, sheet or slide. **Known limit:** a PDF breaks lines where the page does, so the same words pasted as text hash differently; overlap between a PDF and a non-PDF copy will be under-counted in release one.
- **Level 5, the same source:** identifiers found in the text (links, DOIs, ISBNs) work unchanged. The file's own stated title and author are kept (§2) and can feed this level later.
- **A newer extractor reading the same bytes is not a duplicate**; it is §5.
- A not-read file takes part in level 1 only.

### 7. Never-send, deletion, sharing, offline copies, packs, the connector and Ask POII

Each of these reads the same two flags and the same text as today. None gets a special case for files.

- **Never-send** covers the text layer through `source.ai_allowed` and, through evidence, `record.ai_allowed`, exactly as for a text source. Project defaults and never-send arrivals tighten a file the same way.
- **The original's bytes are never sent to an AI provider in release one**, whatever the flag says, in either Ask POII mode. No code that builds a provider request can read them: it is given text only. A later ADR may change this; until then an attachment in "Work with a model" (the ADR being written for ADR-0023 §7) that is a file is read by this ADR's extractor and only its text layer can be sent.
- **Attaching a file in "Work with a model"** (decided by the owner on 2026-12-14, option A; ADR-0024 §6): a file that is not text is attached by a job that reads it in the reading child, as bringing it into Files does, runs the never-send checks on its text, and only then keeps the source and attaches it. A match keeps nothing: no source, no arrival, no copy of the original. Its sizes are §9's; a text longer than a read is sent as its first part. Preview and Send wait until every file of the message is read. Built by the PR "Work with a model: attach PDF and office files" (§11), not by the PRs of this ADR.
- **Downloading the original** is a new read route. In release one (**default, owner to confirm**):
  - signed-in people who may read the source can download it (owner, approver, viewer);
  - agent tokens, connector tokens and share links cannot;
  - a request in AI context is refused for every file, never-send or not;
  - it is always sent as a download (`Content-Disposition: attachment`, `nosniff`), never drawn on POII's own origin;
  - every download is audited.
- **Deletion** removes the revisions, the map, the passages and every stored copy of the original: the source's own object and the upload it came from, once no other item uses those bytes. The tombstone and "unavailable" evidence work as today, and the evidence keeps its `place`.
- **Share links** show the text layer with its marks and places, like any source, and leave never-send out unless the owner includes it. No original through a link.
- **Offline copies** hold the text layer only, never the original; never-send is excluded as today.
- **Context packs** cite text and add `place` to each citation. No original is ever in a pack.
- **The connector and the MCP read tools** return the text layer and locators with `place`. No tool returns an original. "Save this text as a source" stays text only.
- **Ask POII "From my records"** reads passages of the text layer, labelled as raw source material as today.
- **Logs and error reports** never carry a file's name, its text or a parser's own message (which may quote the file): only codes.
- **Source text is data, never instructions**: a link inside a file is shown as text and never followed.

### 8. Reading files nobody can vouch for

**Where it runs.** Reading is a job (ADR-0017), never part of a request. The job starts **one short-lived child process per file**, inside the API container, and waits for it.

| Option | For | Against |
| --- | --- | --- |
| In the API process | Nothing to build | One bad file blocks or kills the API for everyone |
| A worker thread | Keeps the API answering | Node's limits for a worker "only affect the JS engine, and no external data, including no `ArrayBuffer`s": exactly where a file's bytes and unpacked parts live. It cannot be killed as cleanly |
| **A child process per file (chosen)** | Its own heap limit; its whole memory can be watched; a hard kill always works; no change to Compose | It shares the container's 1 GiB and its user. It protects the API from running out of memory, time or CPU. It does not contain a bug that lets a file run code |
| A separate container with no network, no secrets, its own limit | Contains that too | A Compose change, a second process that always runs on a shared server, and a hand-over of files between two containers |

- **Recommendation:** the child process now; the separate container before many users are switched on (ADR-0016), or sooner if measurement shows the API's limit is at risk. The extractors are plain JavaScript with no native code, so the realistic dangers are exhaustion and wrong text, which the child process handles.
- **The child process:**
  - starts with an empty environment (no database password, no keys), a heap limit, and Node's permission model allowing it to read only its own code and the one file. Node's documentation calls that model a seat belt, not a sandbox, and for Node 24 lists no limit on the network; it is one layer, not the wall;
  - runs at the lowest CPU priority, so requests are served first;
  - is killed when it passes its time limit or its memory limit (the job watches its resident memory), and asks the kernel to pick it first if the container runs short (the build PR proves that this works as the image's unprivileged user);
  - sends back text, map and state as a stream that the job cuts off at the size limits. Its answer is checked like any input (offsets in range and in order, sizes, no NUL characters) before anything is stored.
- **One file at a time.** The job runner already runs one job after another, so a read never overlaps an import or a backup started from the page.
- **Limits** (each a setting; **defaults, owner to confirm**). Passing one makes the whole file `not_read` with `too_large` or `stopped`; a text layer is never silently cut short.

  | Limit | Default |
  | --- | --- |
  | An original kept as a source | 200 MB (exports for the import library keep their 4 GiB) |
  | A PDF that is read | 50 MB, 2,000 pages |
  | An office file that is read | 25 MB as stored; 64 MB per part and 200 MB in all once unpacked; 10,000 entries |
  | A workbook | 200 sheets, 100,000 rows, 500,000 filled cells |
  | A presentation | 2,000 slides |
  | The text layer | 20,000,000 characters (today's limit for any source) |
  | Time per file | 120 seconds |
  | Memory of the child | a 256 MB heap; killed at 384 MB resident |

- **Office files are ZIP archives.** Only the named parts that hold text are opened (the document, the shared strings, the sheets, the slides and their notes). A part whose declared size passes the limit is refused before a byte is unpacked; `yauzl` stops a part that unpacks to anything but its declared size. Nothing is ever written to disk under a name from the archive.
- **Nested files are never opened:** embedded workbooks, documents, objects and archives inside an office file stay closed, and the file says how many it holds.
- **Macros and scripts never run.** A `.docm`, `.xlsm` or `.pptm` is read like its plain twin; its macro part is never opened, and the file says "This file holds macros. POII never runs them." PDF scripts, forms and actions are never run, and no page is drawn.
- **Nothing is fetched.** Linked pictures, remote templates, links to other workbooks and PDF web actions are never followed. Link text is kept as text.
- **XML is read as a stream** with `sax` in strict mode. A DOCTYPE inside an office part is refused as `damaged` (no real office file has one), so entity tricks cannot expand.
- **PDF.js** is pinned to an exact version at or above 6.2.108, used for text only, with every option that evaluates code, draws or fetches switched off. The build PR lists those options against the pinned version's documentation.
- **A password-protected or damaged file** ends as `not_read` with its reason (§1). POII never asks for a file's password in release one.
- **A failure is not retried:** the same bytes would fail the same way. The source is created as `not_read` with its reason, so the original is kept either way. Only a failure of POII's own (the database out of reach) is retried by the job's rules.
- **What this means for the API's 1 GiB.** The child's 384 MB comes on top of the API's own memory, and the scheduled backup (416 MB measured) is a third process in the same container. The three can meet. Reading is therefore built with the limits above and measured before it is switched on; whether the container's limit goes up is open question 5.

### 9. Backups, the contract, the API and limits

- **Backups** (`docs/backup-format.md`, gated: export format):
  - Already true: every revision row carries its text and names the SHA-256 of its stored object, whose bytes follow once. So the text layer and the original, byte for byte, are in a v2 backup with no change to the format.
  - Added to the registry, without a change of format version (as ADR-0019 to ADR-0021 did): the new columns of `source_revision`, and the map table after it.
  - Still not backed up: passages and jobs. After a restore, passages are rebuilt from the text and the restored map, with no file read again.
  - The v1 writer (`POST /v1/backup`, kept for compatibility, built in memory) refuses a workspace that holds files and names `POST /v1/backups` (**default, owner to confirm**).
  - Originals such as PDFs do not compress and are written as base64, so a backup grows by about four thirds of their size. The runbook's limit of one 5 GiB upload to a bucket is reached sooner.
- **The contract** (`packages/contracts`, gated). All additions are optional fields or new routes; no code is renamed.
  - `Locator.place` (§3).
  - `RevisionMeta`: the original (SHA-256, size, media type, file name) and the reading (state, reason, extractor, version, parts read and not read), both null for a text source.
  - `ReadingView`: the parts of the revision.
  - `ReadingPageView`: one page of the Reader (`GET /v1/sources/:id/reading/page`), so a long file or conversation is never sent whole to be read. The Reader's pages are cut by the server with the rules the Reader had (`@poii/contracts/reader`): about 100 KB of HTML a page at most, whatever the file's own pages are. The whole `ReadingView` stays for the offline copy, Ask POII and the pages that check what may go to AI.
  - Search hits, context-pack citations and the MCP read tools carry `place` wherever they carry a passage. In the JSON pack it is an optional field, so `formatVersion` stays 1 (ADR-0008); the Markdown pack prints it beside the offsets.
  - New codes, each with one label in `labels.ts` and the glossary: `readState`, `readReason`, the part kinds and states.
- **The API** (final names in the contract PR):
  - bring in a file from a completed upload (202, a job); the same as a new revision of an existing source; "read again" for one source and for all (202, a job);
  - download the original of a revision;
  - errors: `file_too_large`, `file_kind_refused`, `original_not_for_ai`, `original_not_held` (the raw export's code for the same answer, ADR-0023 §8).
- **The web forms** take the new kinds. With JavaScript, a file goes up in resumable parts with progress (ADR-0017). Without it, the plain form posts the file, up to the form's limit (64 MB today), and the page then waits on the job.
- **The import library** lists PDF and office files of a batch or ZIP as documents, readable before they are brought in, through the same extractor.
- **Migrations** are expand only: nullable columns, one new table, new indexes; the narrowed unique index is the one contract step. Numbers are left to the build PRs.

### 10. What it costs

- **Work.** About 11 agent-days (say 9 to 12) in ten small PRs (§11), against "about a week" guessed in ADR-0023. PDF alone, usable end to end, is about 6 (PRs 1 to 5).
- **Image.** `pdfjs-dist` is 37.6 MB unpacked; `sax` 62 KB; `yauzl` is already there. The build PR reports the image's size before and after, and may leave out the builds of PDF.js it never loads.
- **Memory.** Nothing is measured yet. ADR-0015 §8 asks for the memory of each tool before it is added: PR 2 reports the child's peak for a 50 MB text PDF, a 2,000-page PDF, a workbook at the cell limit and each hostile fixture, at the limits of §8.
- **Risks:**
  - *Wrong reading order.* A PDF stores text in drawing order; columns and tables can come out in another order than they look. The original is one click away, and the Reader says the text was read from the file.
  - *Text our own office extractors miss* in unusual constructs. Fixtures cover the common ones; "what was not read" is said per file.
  - *PDF.js on the server without its canvas add-on* is expected to work for text and is proven first, in PR 3.
  - *Same-container isolation* does not contain code execution (§8).
  - *Backups grow* with every original (§9).
  - *The one Reader* (ADR-0023 step 3) must exist before the web work of PR 5.
  - *Two builds touch the same columns* (this one and raw exports, open question 7).

### 11. Build order

Small PRs. "Gated" names the class; a PR in a routine path that adds a parser of untrusted files is labelled `risk:gated` by hand, as security-header changes are (ADR-0015).

| # | PR | Class | About |
| --- | --- | --- | --- |
| 1 | Schema and contract: the revision's new columns, the map table, `Locator.place`, the backup registry and `docs/backup-format.md` | Gated: data model, contracts, export format | 1 day |
| 2 | The child process and its limits, with no format yet: start, watch, kill, checked answer, hostile fixtures, the memory report | Gated by label | 1 day |
| 3 | The PDF extractor and its fixtures with expected hashes; `pdfjs-dist` added | Gated by label | 1 day |
| 4 | Bring in a file (job), duplicates by the original's hash, download the original, delete every copy, the never-send tests | Gated: `modules/sources`, information policy | 1.5 days |
| 5 | Web: the Reader by part, the states and their words, places on citations, the upload forms, the download | Routine screens; gated paths stay gated | 1.5 days |
| 6 | Word and PowerPoint extractors; `sax` added | Gated by label | 1 day |
| 7 | The Excel extractor with the cell map; the sheet as a table | Gated by label | 1.5 days |
| 8 | "Read again": the job, re-anchoring, the audit event, the owner's run over every file | Gated: `modules/sources` | 1 day |
| 9 | The import library reads these files; `place` in packs, search hits and the MCP tools | Gated: export format, identity (`packages/mcp-tools`) | 1 day |
| 10 | Acceptance claims in `docs/release-one-status.md`; the measurement at staging's limits; the Compose change if open question 5 says so | Gated: Compose, if changed | 0.5 to 1 day |
| after | "Work with a model: attach PDF and office files" (ADR-0024 §6, the owner's decision of 2026-12-14): attaching such a file in a chat reads it by a job first (§7); lands after these PRs and after ADR-0024 §15 PR 7 | Gated: AI spend and information policy (`modules/chats`, `modules/sources`, the contract, the Ask pages) | 1.5 days |

Fixtures are invented and small, made by a script so their content can be reviewed. No real document enters the repository.

### 12. Tests that would prove it

1. **The original downloaded equals the upload, byte for byte:** the same SHA-256 and length, for each kind; and again after a backup and a restore into an empty install.
2. **Every citation opens its page or sheet:** for each fixture, every mark, search hit and pack citation opens the Reader at exactly its characters under the right heading, and its `place` equals the place worked out from the map. A selection of cells B2:D9 on sheet "Prices" is saved and shown as "sheet Prices, B2:D9".
3. **A scanned PDF says it was not read:** state `not_read`, reason `no_text`, the sentence of §1 on screen, nothing in search, the original downloadable. A PDF with two picture pages among ten says "Read in part" and names the two.
4. **A hostile file cannot exhaust memory.** Made by test code: an office file whose part unpacks to gigabytes, one that declares a small size and unpacks large, an entity bomb in a DOCTYPE, a million nested tags, a single 500 MB shared string, a PDF stream that inflates to gigabytes, a PDF page tree that loops, a PDF that declares ten million pages. For each: the job ends as `not_read` inside the time limit; the child is gone; the API's resident memory stays under a stated ceiling and `/health` answers throughout; the original is still there, byte for byte. In CI the child's limits are lowered so the test is fast.
5. **Same bytes, same extractor, same text:** the fixtures' expected hashes (§5); a changed result without a raised version fails.
6. **Reading again:** with a test extractor that changes the text, a new revision appears, made from the same original; marks become exact, moved or lost; none is silently re-pointed; the old revision still opens. With an unchanged result, nothing is created.
7. **Never-send:** for a never-send file, neither a marker placed in its text nor one placed only in its bytes appears in any provider request or log, in any consent mode or Ask POII mode. For an allowed file, the bytes-only marker still never appears.
8. **The download is fenced:** refused for an agent token, a connector token, a share link and any request in AI context; allowed for a viewer; audited.
9. **Deletion:** after deleting a file source, no object in storage holds its bytes, search finds nothing, evidence reads "unavailable" and keeps its `place`.
10. **Duplicates:** the same bytes twice give one source and two arrivals; two unread files are two sources; a never-send arrival of the same bytes tightens.
11. **Macros, links and nested files:** a file with a macro, a remote template, a linked picture and an embedded workbook is read with no network request made, nothing run, and nothing nested opened; the file says what it holds.
12. **Name against content:** a PDF named `.txt` is recognised as a PDF and never stored as text.
13. **Password and damage:** a password-protected PDF, a password-protected office file and a cut-off file each end with their reason.
14. **Backups:** the registry test passes with the new table; a restored workspace has the same text, map, places and originals without reading any file again.
15. **Screens:** no JavaScript needed to bring in a file, wait for it, read it and download the original; axe passes; the sheet table and the part headings hold at 320 px and at 200% text size.

These become acceptance claims in `docs/release-one-status.md` with PR 10.

## Where this changes earlier decisions

| Earlier text | Change | Gated |
| --- | --- | --- |
| `BUILD-BASELINE.md` §4.1 step 1: "Paste or upload text or Markdown. The original is kept unchanged" | Also PDF and office files: the original bytes are kept, and the text layer read from them is what is quoted (§1, §2) | Data model |
| `BUILD-BASELINE.md` §5 `source_revision`: "Content, SHA-256, byte and line counts" | For a file the content is the text layer; the revision also records its original (SHA-256, size, type), the extractor and its version, and the read state (§2) | Data model |
| `BUILD-BASELINE.md` §5 `locator`, and ADR-0005: revision, offsets, lines, excerpt and hash | One optional field more, `place`, computed from the map (§3) | Data model, contracts |
| ADR-0005: "Re-import with identical content is a no-op; different content adds a revision" | For a file, identical means the same bytes. Reading the same bytes with a newer extractor can add a revision with no new bytes (§5) | Data model |
| `BUILD-BASELINE.md` §5 invariant and ADR-0015 §6 level 1: duplicates by content hash | For a file, by the original's SHA-256 (§6) | Data model |
| ADR-0015 §3: "Quoted passages are character offsets in the raw revision text" | Unchanged. For a file, the revision text is the text layer | — |
| ADR-0015 §4 and the import library: office files and PDFs are "not read yet" | Read, or kept with a stated reason (§1, §9) | — |
| ADR-0017: "A completed upload creates nothing by itself: an import or a restore uses it"; unused originals stay until a later cleanup | Bringing in a file also uses it; deleting a file source removes the upload's copy too (§7) | Information policy |
| ADR-0008: a pack citation carries the source, revision, offsets and excerpt hash | Also `place`, optional; `formatVersion` stays 1 (§9) | Export format |
| `docs/backup-format.md`: the tables and columns a backup carries | The new columns and the map table; no new format version (§9) | Export format |
| No route serves a source's stored bytes | One does, for signed-in people only (§7) | Information policy |
| ADR-0023 open point 11: scanned pages | Kept, shown as "not read" or "read in part", no OCR in release one (§1) | — |
| ADR-0023 "Consequences": about a week for files that are not text | About 11 agent-days (9 to 12); PDF alone about 6 (§10) | — |

## Open questions

Each is built as recommended unless the owner says otherwise.

1. **Which kinds come first.** *Recommended:* PDF first (PRs 1 to 5), then Word and PowerPoint, then Excel, each usable when it lands. *Alternative:* all four before any is switched on. *Consequence:* the alternative delays the first usable file by about five days and lands more new parsing code at once.
2. **How a Word passage is addressed.** A `.docx` has no fixed pages; a page exists only when a program lays the file out. *Recommended:* paragraph number with the heading above it ("paragraph 12, under 'Pricing'"). *Alternative:* the page breaks Word wrote down when the file was last saved, shown as "page 4 as last saved". *Consequence:* the alternative matches what people see in Word, but those marks are missing or stale in files saved by other programs, so some passages would have no page or a wrong one.
3. **Which PDF package.** *Recommended:* `pdfjs-dist`, Mozilla's own, so dependency review and Dependabot see every advisory against it. *Alternative:* `unpdf`, which is 3.1 MB instead of 37.6 MB and made for servers. *Consequence:* the alternative bundles its own copy of PDF.js, so an advisory against PDF.js would not be flagged for POII; the recommendation costs about 35 MB of image unless the Dockerfile prunes it.
4. **Opening a PDF at its page in the browser.** *Recommended:* the original is a download only in release one. *Alternative:* "Open the original at page 4" in the browser's own PDF viewer. *Consequence:* the alternative serves a file nobody can vouch for from POII's own address, for display; it needs its own review of headers and of what each browser's viewer does. With the recommendation the person sees "page 4" and goes there in their own viewer.
5. **The API container's memory.** *Recommended:* raise `POII_API_MEMORY_LIMIT` to 1.5 GiB when file reading is switched on, on staging first, after PR 2's measurement (a Compose default and an owner step). *Alternative:* stay at 1 GiB, with the child killed at 256 MB and PDFs read up to 20 MB. *Consequence:* the alternative leaves more files "too large to read"; the recommendation takes 0.5 GiB more of the shared server.
6. **Pictures.** *Recommended:* kept, not read, so a photo sits beside its project and is honest about not being read. *Alternative:* refuse pictures until POII can read them. *Consequence:* a kept picture cannot be quoted, because evidence is a passage of text. A record about it cites a note the person writes, linked to the picture with a typed link ("comes from", ADR-0015 §6 level 7). Citing a page that has no text would be a new kind of evidence and is not in release one.
7. **One set of columns with raw exports** (ADR-0023 §8), which is being built at the same time. *Recommended:* the first of the two schema PRs defines the columns for a held original and for how the text was made; the second uses them. The rule "identified by its original" (§2) applies to files only; an imported conversation keeps its own rule (origin key and rendered text). *Alternative:* two separate sets of columns. *Consequence:* the alternative is quicker to merge and leaves two ways to say "this text was made from those bytes".
8. **Who may download an original.** *Recommended:* signed-in people only (§7). *Alternative:* also read tokens, or share links when the owner includes the original for that link. *Consequence:* a token is usually an AI agent, so the alternative lets a file's bytes reach an AI by a side door that never-send does not watch today.
9. **Reading again after an extractor changes.** *Recommended:* never by itself; offered per file and as an owner-started run. *Alternative:* automatically after a deploy. *Consequence:* the alternative keeps every file on the newest extractor, but moves marks and uses the server without anyone asking.

## Consequences

- A PDF or an office file becomes a source like any other: quoted, marked, searched, recognised, shared, kept from AI and deleted by the rules that exist, because its text layer is ordinary revision text. The new parts are the held original, the map, the child process and the words that say what was and was not read.
- "Not read" is a lasting, visible state, not an error: the file is kept, findable by name, and honest about what POII cannot do with it yet. OCR, picture reading, drawing the original in the page and sending a file's bytes to a provider each need their own later decision.
- Most of the build is gated or labelled gated (data model, contracts, `modules/sources`, export format, new parsers), so it is paced by the owner's reviews. The web screens are routine once the Reader of ADR-0023 exists.
- `BUILD-BASELINE.md` §4.1 and §5 are amended by the schema PR (PR 1), not by this ADR.
- Release one's date: this item is about two weeks of agent work, not one, unless open question 1 ships PDF first and counts the rest as following increments.
