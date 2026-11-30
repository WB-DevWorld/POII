# ADR-0015 Release one widened: a readable POII, three ways in, basic sharing, offline reading, Ask POII and the connector

Status: accepted (owner decision) · 2026-11-30 · Records the owner's decisions of 2026-11-30, which amend ND-1 of 2026-10-09. The decisions themselves are recorded privately outside this repository; this ADR applies them. Points marked **builder's resolution** are the builder's proposals for applying them where they meet an earlier ADR; the owner reviews them with this ADR. Points marked **default, owner to confirm** are built as written unless the owner changes them.

## Context

Release one was the manual workflow plus optional AI extraction (ND-1, `BUILD-BASELINE.md` §3). Staging has run it since 2026-11-24. The screens work, but a person who has not seen POII does not know where to start: sources and records appear as lists of codes and numbers, with no sense of what to do next or how a record affects the whole. In practice ideas are raised, refined and decided in conversations with assistants such as ChatGPT, Claude and Perplexity. POII should be read the same way.

The owner also expects a full-account ChatGPT export in early December, larger than today's limits (100 MB per API request, 64 MB per web form, one in-memory JSON backup), and wants POII built so that many people can use it later, like a SaaS. An engineering audit of `main` `6f95247` (2026-11-30, kept privately) set the targets listed below; the owner accepted them as acceptance criteria.

## Decision

### 1. Scope of release one (amends ND-1)

Release one now includes, in addition to M1 and M2:

- **Read.** A reading-first web app: a Start screen, every source shown as a conversation or an article, records marked in place where they quote the text, acting on them in place, a decision page told as a short story, and "the current picture".
- **Big imports, reviewed.** An import library for a whole ChatGPT or Claude export, a batch of files or a folder's worth of documents, with every item readable before anything is imported, and a review queue afterwards. Importing many or all conversations the owner chooses after review is in. **Default, owner to confirm:** that wording replaces the exclusion "bulk import of all past chats".
- **Browse.** Files and folders, as its own route: a navigation view over the same sources and records, never a second place where knowledge lives.
- **Organising and recognition** that need no AI: projects, folders, tags, topics, mentions, rules, and recognition levels 1 to 5 and 7 (section 6).
- **Basic sharing.** One more person as viewer or approver, and read-only share links for one item. Organisation administration stays out.
- **Installable app with offline reading** of recently read items. Offline changes stay out.
- **Ask POII**, a chat inside the web app, and a **remote connector** so that Claude (web, desktop and phone apps) and ChatGPT (developer mode) can use POII as a chat front end. This brings **propose-only MCP write tools** into release one.
- AI consent modes, daily caps, cost on every reply and model defaults per task (section 11), because Ask POII and the connector depend on them.

Still excluded until the owner accepts release one: automatic or background import of past chats, automatic ChatGPT sync, scheduled drift detection, organisation administration, a separate KnowledgeMesh, research workflows, native mobile apps, offline changes and sync, billing. Still avoided: speculative services, generic frameworks, graph canvases, vector search.

Three ways in, one set of records: **Read**, **Browse** and **Ask**. Each person chooses which screen POII opens on (Start, Files and folders, or Ask POII). The default is Start.

### 2. Order

Small PRs, as before. The reading-first work comes **before** backups and production.

0. Urgent fixes: the never-send-on-duplicate gap and recording every arrival; security headers and sanitising imported text; container hardening; an external uptime check and a disk alert; the many-users ADR (design only).
1. The reading-first screens (Start, reading view with marks, acting from a mark, marking from selected text, the decision page, the current picture), with the responsive system and its tests. The existing screens move to the new design as they are touched.
2. The import library and review queue, Files and folders, the organising basics that need no AI, per-passage indexing, resumable import jobs and uploads, and backups that work at any size.
3. Encrypted off-server backups, self-hosted monitoring and the uptime check, the Cloudflare proxy once its preconditions hold, and production on the shared server with limits. The owner does the owner steps and gives the activation phrase.
4. Basic sharing.
5. The installable app with offline reading.
6. Spending controls, cost display, consent modes and model defaults per task.
7. AI "find decisions" in the reading view, AI organising suggestions and the result cache; then Ask POII.
8. The remote MCP endpoint with OAuth, then the propose-only write tools.
9. The new acceptance criteria with tests, and a first-use test with people who have never seen POII.

Ask POII and the connector reach production by continuous deployment after production is active. Release one acceptance waits until all of it passes. Until backups run, the owner downloads a manual backup from POII's Backup page after each session that enters real material on staging, and staging data is treated as production data.

### 3. Reading view and Start

- **Start** replaces the counts page, with three ways in: "Bring in a conversation or document" (paste, upload, or pick from an export); "Continue reading" (recent sources with how many suggestions wait in each); "What's decided now". An empty workspace shows what to do first and offers a short fictional sample conversation (**default, owner to confirm**).
- **Reading view.** Conversations (imports, the Claude Code hook, later Ask POII and connector saves) appear as a chat: who spoke, when, one message after another. Documents appear as an article. The original text is never changed. Long conversations render in chunks; "jump to mark" loads that part.
- **Marks.** Every record that quotes a passage is highlighted where it sits, with its kind and state shown by a word or icon as well as colour, a margin rail listing the marks, and next/previous. Overlapping marks stay separately reachable. A quoted passage that moved or was not found in a newer revision is shown as such.
- **Acting in place.** A mark opens a card (a bottom sheet on phones) that says in plain words who said it, who confirmed it, what it replaced, what replaced it, and the current decision on the same subject. Actions: confirm, edit, reject, set the stage (done, observed), and "replace an earlier decision" (search, pick, explain).
- **Builder's resolution (ADR-0005).** A confirmed record's content and attribution are immutable. So "edit" on a confirmed decision opens "Write a replacement": a new record that supersedes it and needs its own confirmation. Only candidates get new versions in place. Corrections apply to records, never to the source text.
- **Marking from text.** Select any passage and choose "This is a decision / requirement / fact / question"; that saves a suggestion quoting exactly that passage. Touch handles on phones and tablets.
- **Offsets.** Quoted passages are character offsets in the raw revision text. The reading view renders the raw text with reading typography first. Markdown rendering is added only with an exact map from rendered text back to raw offsets.
- **Decision page** as a short story: where it came from (the quote, linking back to that place in the conversation), its stages over time, what it replaced and what replaced it, related records.
- **The current picture:** what is decided now, what is still open, what waits for the owner, and "what changed since [date]", each linking back into the reading view.
- Plain words everywhere (ADR-0014); codes and ids stay under "Technical details". Tables are never the only way to see something.
- Ask POII reuses this reading view: a chat saved as a source shows in the same view with the same marks. It is built once.

### 4. Import library and review queue

- A batch can be a full ChatGPT or Claude export (ZIP or `conversations.json`), several files, or a folder of documents. Each original upload is kept once, unchanged, with its SHA-256. Exports larger than today's limits are accepted through resumable uploads in chunks and streaming parsing; POII says plainly what was and was not read. ZIP handling limits total size and file count and refuses paths that escape the target.
- The library lists every conversation and document with title, date, ChatGPT project (where the export has one), number of messages, length and the first lines; it filters by project, date and words; "Open" shows the full conversation or article before anything is imported.
- Each item is marked "Bring in", "Skip" or "Later", one at a time or many at once, with progress ("reviewed 40 of 312"). Importing stays the owner's choice per item or selection; nothing syncs by itself. Re-importing the same item creates nothing new.
- The review queue walks the imported items one at a time in the reading view: "Next conversation", how many suggestions wait in each, "Done reviewing".
- Speakers, times, edited and regenerated branches where the export has them, and ChatGPT project ids are kept. What cannot be kept yet is said on screen.

### 5. Files and folders, and the opening screen

- Folders and projects are a navigation view over sources and records. Screen: a folder tree, the items in the chosen folder, and a details pane (where it came from, where it is filed, what is marked in it). Opening an item shows it in the reading view.
- A source can sit in several folders and belong to several projects, with one home project. A project can carry defaults such as "never send to AI".
- Filing, moving or removing from a folder never changes the source, its revisions or its records, and is audited. Folders nest; a folder can never end up inside itself.
- Saved views fill themselves: decided now, waiting for me, replaced decisions, never sent to AI. Items not filed yet stay kept and searchable under "Not in a folder yet".
- From an export, each ChatGPT or Claude project becomes a suggested folder and project; the owner accepts the suggestions.

### 6. Organising and recognition

- **Labels.** Topics (one shared tree of categories and subcategories with synonyms, exportable as SKOS), tags (personal labels, suggested while typing, mergeable, promotable to a topic) and mentions (people, apps, technologies, organisations, links, publications, each with a page). They share one table with a kind column, so a tag can become a topic and merges keep stable ids. Most people see only projects, folders and tags.
- **Assignments.** Each is its own row: what it is attached to (source, passage or record), who or what made it (a person, a rule, or AI with its model), suggested / confirmed / rejected, confidence, and the evidence passage. Rejected suggestions do not come back.
- **Who organises.** The owner organises. Rules without AI apply at once, are marked "by rule" and can be undone; after the same manual action twice, POII offers a rule. AI only suggests (dashed, accepted one by one or in bulk), under the same consent modes, caps, cost preview and never-send rules as all AI use. Only new passages are sent; results are cached by text, model and instructions.
- **Recognition levels.** 1 same bytes (stored once, every arrival recorded: who, when, from where, file name, settings); 2 same text after normalisation (line endings, spaces, Unicode); 3 same conversation by export id (exists); 4 overlapping passages by passage hashes and similarity fingerprints ("82% already in POII"); 5 same source (cleaned links, DOIs, ISBNs, title and author); 6 same meaning (AI or a local model, always a suggestion, **after release one**); 7 typed links (same as, replaces, supports, contradicts, mentions, comes from).
- **Safety.** Recognition links; it never merges or deletes originals. Words repeated on a later date are kept as evidence. Recognition stays inside one workspace. **The strictest never-send setting wins.**
- **Builder's resolution (baseline §5 invariant on duplicate imports).** A duplicate import still returns the existing source and adds no revision. If the arrival is marked never-send, the existing source becomes never-send (never the reverse), and the arrival is recorded. "Re-importing changes nothing" therefore means: nothing new is created, a never-send mark can only tighten, and the arrival is logged.

### 7. Every device

Device classes: phone under 600 px (bottom bar, cards, bottom sheets); 600–899 (icon rail, side sheet); 900–1279 (collapsible side menu, text plus marks rail); 1280–1919 (side menu, text, rail and an open card); 1920 and wider (a persistent extra pane, never wider text). Container queries let panels adapt to their own width. Reading text stays near 70 characters a line. Touch targets are at least 44 px and nothing needs hover. Desktop gets keyboard shortcuts. Safe areas, dynamic viewport units, the reading position kept on rotation, reduced motion and forced colours are handled. Pages show loading states.

Tests: axe on every page; screenshots at 320, 390, 768, 1024, 1440 and 2560 px in both orientations and at 200% zoom; a keyboard-only journey; Lighthouse budgets on a mid-range phone profile over slow 4G.

The owner's UI/UX standard ("Chameleon", adopted 2026-11-30) applies to every screen: WCAG 2.2 AA, Core Web Vitals targets, deterministic logic first, AI optional, and permissions never changed through personalisation.

### 8. Engineering quality

- **Built for many users, switched on later.** Every new table gets a workspace id and a creator; every check goes through the one authorisation path with the resource in hand; folders, labels, chats and connector grants are per person and per workspace. A many-users ADR is written first, as a design only: tenancy, roles (owner, admin, approver, contributor, viewer, guest, agent token), sharing by role and by link, row-level security, quotas, an admin console and operator access.
- **Backups at any size.** A streamed, compressed backup format; restore without the 100 MB request cap; nightly `pg_dump` plus a copy of stored originals off the server; tested with a large synthetic workspace. Backups go to a bucket off the server with versioning, encrypted with public-key encryption (for example age): the server holds only the key that locks, the owner holds the key that unlocks. CI uses a test key pair; the real drill asks the owner for the key at that moment.
- **Large content.** Search is indexed per passage (avoiding PostgreSQL's 1 MB `tsvector` limit; the same passages serve recognition), ranks before building snippets, and is tested with the largest exported conversation.
- **Background jobs.** Imports, AI calls, exports and backups run as resumable jobs on a PostgreSQL-backed queue with progress; the page checks on them. **Builder's resolution (ADR-0002, baseline §6):** ADR-0002 allowed a queue once a measured need appears. The need is now measured (requests over about 100 seconds are cut by the proxy, and the export exceeds the request cap). The queue uses PostgreSQL only, so no new service is added; Redis or BullMQ stay the later option. The queue gets its own short ADR.
- **Security.** Headers: CSP, HSTS, frame-ancestors, Referrer-Policy, Permissions-Policy. The reading view renders imported text with no raw HTML, safe links and no remote images by default. Containers run as a normal user with memory and CPU limits, isolated service names, and the PostgreSQL image pinned by digest.
- **Monitoring**, self-hosted and lightweight: server and PostgreSQL metrics with alerts for disk, memory, errors, slow responses, failed backups and certificate expiry; error tracking that never captures request bodies or source text; one external uptime service that calls only `/health`. The memory each tool uses is reported before it is added.
- **Cloudflare proxy** for the staging and production hosts, switched on only when (1) no request waits longer than about 100 seconds, (2) uploads go in resumable chunks of about 10–20 MB, (3) the origin uses SSL mode "Full (strict)" with a certificate that renews behind the proxy (renewal tested), trusts `CF-Connecting-IP` only from Cloudflare so the sign-in rate limit sees real addresses, and refuses direct access through authenticated origin pulls or a firewall, and (4) the staging HTTP/3 smoke check accepts an HTTP/3 offer made by Cloudflare. Static files are cached; private pages stay `no-store`. Never-send governs AI providers, not the network path: Cloudflare sees traffic in transit, and the owner accepted that.
- **Production** stays on the shared server with memory and CPU limits per container, and a written plan for rebuilding on a new server.

### 9. Basic sharing

- One more person, invited by a one-time link that expires in 7 days, as **viewer** (reads only) or **approver** (reads; proposes; confirms, rejects and replaces records; cannot delete or manage people, tokens, caps or settings; uses AI only if the owner allows it, within their own daily cap, off by default). Approvals name who confirmed, as today (authority `delegated`). Removing the person takes effect on their next request.
- Read-only share links for one item: a conversation with its marks, a decision's story, the current picture, or a context pack. A link expires after 30 days unless another date is set, can be revoked, is hidden from search engines, leaves out never-send material unless the owner includes it explicitly for that link, logs every view, shows only that item with no workspace navigation, and is rate-limited.
- These are defaults the owner can change in settings.

### 10. Installable app and offline reading

PNG icons (192, 512, maskable), an Apple touch icon and install screenshots. A service worker caches the app shell and static files; pages load network-first with an offline page. Recently read items can be read offline, never-send items excluded by default, everything cleared at sign-out and when an item is deleted, and the app shows what is available offline. No offline changes yet; typed drafts stay on the device until they can be sent. Designed for the limits of iPhone and iPad (no background sync; stored data may be cleared).

### 11. AI consent, spending and models

- **Consent modes**, all configurable: approve every message; approve once per chat with a stated scope; or a standing approval in settings, revocable at any time. **Default for a new chat: once per chat (default, owner to confirm).** In every mode each reply shows exactly what was sent to which provider and model, and never-send material is never sent.
- **Builder's resolution (ADR-0007, baseline §4.2 step 1).** ADR-0007 makes every AI action a preview followed by an execute bound to that preview, and shows the preview first. The binding stays in every mode: nothing is sent that a preview did not compute, and never-send is checked at both steps. What changes is when the person sees it: before sending in "every message" mode, and with the reply in the other two modes, inside the scope the person approved. This amendment is gated (AI spend).
- **Caps.** Monthly caps stay (Anthropic USD 20, OpenAI USD 30) and can be raised. Daily caps are added and can be raised; **starting value USD 2 per provider per day (default, owner to confirm)**. **Only the owner can change caps, after re-entering the password, and every change is audited (default, owner to confirm).** At a cap, AI stops with a clear message and the manual workflow keeps working.
- **Cost on every reply:** its cost, the conversation's total so far, the day's remaining balance and the month's remaining balance.
- **Models per task:** a small model for organising and classifying, a mid model for finding decisions, the top model only when it matters or when the owner chooses it. Models and prices are recorded in an ADR (gated). Prompt caching for chats; reuse of AI results by text, model and instructions.

### 12. Ask POII

Answers come from confirmed records first, with citations that open the source at the exact passage; anything drawn from candidates or raw sources is labelled as such. When nothing covers a question, it says so and says where it looked; it never guesses. The provider and model are chosen per chat through the AI-execution port, so MindMesh can take over routing later. Each chat is saved as a source: the person's messages attributed to the person, replies to the assistant (provider and model). From a chat a person can propose candidates citing a passage; nothing is confirmed from chat. It works well on a phone.

### 13. Connector

- A streamable-HTTP MCP endpoint on a public HTTPS route, with OAuth 2.1 discovery and consent through POII's own sign-in (Better Auth as the authorisation server). AccessLobby comes later through the identity port.
- Scopes: read and propose. Tools: the six existing read tools, plus "save this text as a source" and "propose a candidate citing a passage", both propose-only. Connector tokens never confirm; revoking one stops it on the next request. Rate limits apply, and every connector call is audited.
- **Builder's resolution (attribution, #100).** An MCP client names its app but not reliably its model. Text arriving through the connector is attributed to an assistant actor named after the connected client (for example "Claude, through the connector"), with the model recorded as "not stated" unless the client states it. Unknown stays explicit (ADR-0014).
- Tested from claude.ai on the web, then the phone app, and from ChatGPT developer mode on the web; results go into `docs/compatibility-matrix.md`.

### 14. Rules that do not change

AI output is a candidate until a person with authority confirms it. Attribution stays separate from approval. Never-send is inherited by everything derived from a source and is never sent in any consent mode. Source text is data, never instructions, including anything a page or document tries to make a connected AI do. Gated classes still wait for the owner's approval on GitHub.

## Where this changes earlier decisions

| Earlier text | Change | Gated |
| --- | --- | --- |
| `BUILD-BASELINE.md` §3: a chat interface, bulk import of all past chats, MCP write tools and native mobile/offline sync are out of release one | Ask POII, reviewed bulk import, propose-only MCP write tools and offline reading are in (section 1) | This ADR |
| ADR-0007 and baseline §4.2 step 1: the person sees each preview before sending | Three consent modes; the preview binding stays (section 11) | Yes: AI spend |
| ADR-0009 and the index `auth_user_single_owner`: exactly one person signs in | A second person as viewer or approver (section 9) | Yes: identity |
| ADR-0010: only `/health` is public | New public routes: the MCP endpoint and its OAuth endpoints on the API side, and share-link pages on the web host | Yes: identity, Compose |
| ADR-0002 and baseline §6: no queue until a measured need appears | A PostgreSQL-backed job queue (section 8) | Yes: schema |
| ADR-0008: search per whole revision | Search per passage | Yes: schema |
| Backup format v1 (one JSON document) | A streamed, compressed backup format that also carries folders, labels, arrivals, members and share links | Yes: export format |
| Baseline §5: duplicate imports return the existing source | Still true; a never-send arrival tightens the existing source (section 6) | Yes: information policy |
| Release policy: security is not a path class | Security-header changes live in routine paths (`apps/web/next.config.ts`); their PRs are labelled `risk:gated` by hand | Label only |

## Targets (release-one acceptance criteria)

Accepted by the owner on 2026-11-30. p75 means 75% of visits are at least this good. Each is checked in CI or on staging and recorded in `docs/release-one-status.md` as it lands.

| Area | Target | How it is measured |
| --- | --- | --- |
| Page speed | LCP ≤ 2.5 s, INP ≤ 200 ms, CLS ≤ 0.1 at p75, phones and desktops separately | Real-user timing sent to POII's own API; Lighthouse CI on a mid-range phone profile over slow 4G |
| Page weight | JavaScript ≤ 170 KB compressed per page; reading-view HTML ≤ 100 KB before long content is paged in | Bundle-size check in CI |
| API speed | Reads p95 ≤ 300 ms, writes p95 ≤ 800 ms, AI and imports excluded | Request timing per route |
| Search | p95 ≤ 500 ms with 2,000 sources and 1 GB of text | Large synthetic workspace in CI and on staging |
| Big import | 500 conversations (about 300 MB) without exceeding 1 GB of API memory; resumes after a dropped connection | Import test with a synthetic export |
| Backups | At most 24 hours of data lost (later 1 hour); running again within 2 hours; monthly restore drill passes at real size | Backup runs, drill log |
| Availability (production) | 99.5% a month on one server; alert within 2 minutes | External uptime check every minute |
| Errors | Under 0.5% of requests fail on POII's side; every error carries a request id | Logs and error tracking |
| Accessibility | WCAG 2.2 AA; no serious or critical automated findings on any page; the whole journey works by keyboard alone | axe in Playwright; keyboard journey |
| Screen sizes | No horizontal scroll, clipping or overlap at 320, 390, 768, 1024, 1440 and 2560 px, both orientations, 200% zoom | Screenshot tests at each width |
| Security | Security headers rated A; no high or critical known vulnerabilities in dependencies or images at release; revocation immediate | Header scan, image scan, existing tests |
| AI cost | Cost per 100 imported conversations organised is reported; target set after the first real measurement | AI usage ledger |
| Server resources | Alerts at 75% disk, 85% memory and sustained 80% CPU | Server metrics |

Release one acceptance also needs: sharing (a viewer cannot change anything; an approver can confirm but cannot delete or manage settings; removal and revocation take effect on the next request; never-send stays out of links unless included); offline reading (recent items open with the network off; nothing remains after sign-out); the reading view (every mark opens its exact passage; actions in place keep history; the original text never changes); imports (an export larger than today's limits is kept unchanged with its hash, every conversation in it is listed and readable before import, only what is chosen is imported, re-importing creates nothing new, the review queue reaches every imported item); organising and recognition (the same file, the same text and an overlapping export are recognised; nothing is merged or deleted; the strictest never-send setting wins; rejected suggestions do not return); files and folders (every source can be reached by browsing; filing never changes a source or its records; saved views match the records; the opening screen is remembered); Ask POII and the connector (never-send never appears in a chat or connector request in any consent mode; caps stop AI at the limit; citations resolve; nothing confirms from chat or connector; revoking a connector stops it); and a first-use test in which people who have never seen POII, given only the Start screen and no help, bring in a conversation, find it again by browsing folders, find and confirm a decision in it, replace an earlier decision and find the current picture, **within 10 minutes (default, owner to confirm)**.

## Consequences

- Most of this work touches gated classes (schema, contracts, identity, information policy, AI spend, export format, Compose, workflows). Gated pieces are kept in their own small PRs, so routine screen work can merge and deploy without waiting.
- New contract types and API endpoints for the reading screens are grouped into few gated PRs ahead of the routine screens that use them.
- `docs/release-one-status.md` gains the new criteria as each lands; the owner still accepts release one with the phrase `POII RELEASE ONE ACCEPTED`, and production still needs `POII PRODUCTION ACTIVATION APPROVED`.
