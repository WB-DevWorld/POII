# BUILD-BASELINE — POII

Version 1 · 2026-10-09 · Amended 2026-11-30 (ADR-0015), 2026-12-06 (ADR-0023), 2026-12-23 (ADR-0027) and 2026-12-24 (additions after the launch) · Status: active baseline for release one.

This file is the single baseline. Every agent (Claude Code, Codex, Cursor, ChatGPT) and every person works from it and from the ADRs in `docs/adr/`. Nobody keeps a parallel plan. Changes to this file go through a PR; see [the release policy](docs/release-policy.md) for which changes are gated.

The owner's decisions of 2026-10-09 (recorded privately, outside this repository) settle scope, identity, ownership, delivery and delegation. This baseline applies them. It does not reopen them. The owner's decisions of 2026-11-30 (also recorded privately) amend ND-1 and widen release one; [ADR-0015](docs/adr/0015-release-one-widened.md) applies them. The owner's decisions of 2026-12-06 (also recorded privately) make the New look release one, change the navigation on each device, give Ask POII a second mode, keep each imported conversation's raw export as an original, and put memory, context and decisions in release one together; [ADR-0023](docs/adr/0023-new-look-is-release-one.md) applies them.

## 1. What POII is

POII (Personal/Organizational Intelligence Infrastructure) is an owner-controlled record of evidence, decisions, authority, change history and current state. It gives a person, or any AI, the relevant current context with exact sources: who decided what, what it replaced, what was actually built or observed, and what is still unknown.

In one sentence, for people (owner decision 2026-12-06, ADR-0023 §9): POII keeps what you said, what you decided and where it came from, so you and any AI you use can pick up where you stopped. Memory, context and decisions are one job; none ranks above the others.

AI providers are replaceable workers; POII keeps the knowledge. POII is an independent peer: people, organizations, external apps and AI agents can use it in both directions, and it keeps working when fully detached from every other peer and from every AI provider.

Principles that are not negotiable in the code:

- **Attribution is not approval.** Who said something (and in what role, quoted or pasted) is recorded separately from who decided it, with what authority, replacing what. Pasted assistant text is never recorded as the owner's statement.
- **AI output is a candidate** until a person with authority confirms it. Model confidence never grants authority. A token can propose but never confirm.
- **Sources are immutable.** Re-import creates a revision. Every derived item opens its source at the exact span.
- **Current state is derived**, never edited: current decisions = confirmed decisions minus superseded ones. A superseded decision never shows as current.
- **Three times on every record**: recorded, effective, observed. Unknown and conflicting stay explicit.
- **Permissions pass down.** A source's "never send to AI" flag covers everything derived from it. Deletion propagates to indexes and future exports.
- **"Never out of sync" is measurable**: last observed, stale, unknown and disconnected are shown honestly.
- **Instructions inside sources never execute.** Source content is data on every interface.

## 2. Settled decisions as applied

| Decision | Applied in this baseline |
| --- | --- |
| ND-1 Release one | The complete manual workflow (works with AI and peers off) plus optional AI-assisted candidate extraction. Release-one exclusions and the three acceptance fixtures are kept (§3, §8). **Amended 2026-11-30:** release one also includes a reading-first web app, reviewed bulk imports, files and folders, organising without AI, basic sharing, offline reading, Ask POII and a remote connector with propose-only write tools (§3, ADR-0015). **Amended 2026-12-06:** release one is accepted only on the New look, and also includes a second Ask POII mode, raw exports kept as originals, JSON files, files that are not text, and saving chats from connected tools as they happen (§3, §4.5, ADR-0023). |
| ND-2 Identity | Identity port from day one. Adapters: local/standalone (Better Auth, chosen after the evaluation recorded in ADR-0009) and AccessLobby OIDC (Authorization Code + PKCE; store issuer, sub, person.id; explicit linking with proof of both accounts; no email merge; no automatic fallback during an outage; "this app / all apps" sign-out). Scoped, expiring, revocable owner tokens that read and propose but never confirm. ADR-0004. |
| ND-3 Ownership | One writable master per record. Git: POII code, specs, ADRs. POII database: decisions, evidence, notes recorded in POII. Other systems: their own records. Views, indexes, context packs: rebuildable. KnowledgeMesh is absorbed into POII. MindMesh keeps its own ordinary memories and runs without POII; POII runs without MindMesh; shared records move only by explicit copy or promotion with origin, version, conflict and deletion rules. ADR-0001. |
| ND-4 Delivery | GHCR images identified by digest, Dokploy on existing Hetzner capacity, separate POII database, staging first, existing backup target, restore drill. Manual refresh and staleness labels in release one. Repository public; no LICENSE file for now (all rights reserved until the owner decides). Routine releases follow continuous deployment (docs/release-policy.md). ADR-0006. |
| ND-5 Delegation | Next.js PWA, NestJS modular monolith, PostgreSQL, Drizzle as the one ORM/migration tool, pnpm, Docker, object-storage port (local/S3 now), Redis/BullMQ only when needed. No Payload, no Supabase. The builder decides UI/UX and routine engineering and records material choices as short ADRs. Escalation to the owner only for gated classes and the first production activation. ADR-0002, ADR-0003. |
| Product AI | Anthropic API and OpenAI API through the AI-execution port, each with a hard monthly cap enforced inside POII on top of provider-side limits: Anthropic USD 20, OpenAI USD 30 (owner decision 2026-11-27, #106). AI is off until keys and caps are configured. ADR-0007. Since 2026-11-30 also: daily caps, caps the owner can raise, the cost on every reply, three consent modes and model defaults per task (ADR-0015 §11). |

## 3. Scope of release one

Release one = M1 + M2 below, plus R1 (§4.4), which the owner added on 2026-11-30 (ADR-0015), plus N1 (§4.5), which the owner added on 2026-12-06 (ADR-0023):

- **Read:** Home (it replaces the Start screen, ADR-0023 §4), every source read as a conversation or an article with its records marked in place and acted on there, a decision page told as a story, and "the current picture".
- **Big imports, reviewed:** an import library for whole ChatGPT or Claude exports and batches of files, every item readable before import, and a review queue. Importing many or all conversations the owner chooses after review is in.
- **Browse:** files and folders and projects as a navigation view over the same records; organising and recognition that need no AI.
- **Share:** one more person as viewer or approver, and read-only share links for one item.
- **Offline reading:** an installable app that keeps recently read items readable offline.
- **Ask:** Ask POII, a chat inside the web app, and a remote connector so that Claude and ChatGPT can use POII as a chat front end, including propose-only MCP write tools; with consent modes, daily caps and the cost on every reply.
- **The New look (N1):** one look and one menu on every screen (a side menu on desktops, an icon rail on tablets, a drawer on phones with the message box docked at the bottom), Home, one Reader, and screens that lead with what was said instead of codes. Release one is not accepted on the old look.
- **Memory, context and decisions together (N1):** each imported conversation's raw export kept byte for byte as an original; JSON files read as Read, Structure, Raw and Side by side; "Where you stopped" and "Since your last visit" on Home; a second Ask POII mode, "Work with a model"; files that are not text (PDF, office files) kept as originals with a derived text layer; and chats saved from connected tools as they happen, one tool at a time.

Until the owner accepts release one, these stay out: automatic or background import of past chats, automatic ChatGPT sync (saving a chat from a tool the person connected, as it happens, is in since 2026-12-06; fetching past chats by itself is not), scheduled drift detection, organization administration, a separate KnowledgeMesh, research workflows (ResearchFlow's job), native mobile apps, offline changes and sync, billing, and recognition by meaning (AI). Also avoided until the core journey is in daily use: speculative services, generic frameworks, graph canvases, vector search.

**Amended 2026-12-23 ([ADR-0027](docs/adr/0027-features-beyond-release-one-off-by-default.md)):** the features a competitor comparison found missing (connectors to work apps, meeting capture and import of past chats, search by meaning, team sign-in and administration, checking records again, group proposals and votes, a view of how records relate) may be built and merged before release one is accepted, each behind its own API setting that is off by default. With a setting off, its routes do not exist and no job of it runs. Release one is accepted, and launched, with all of them off; the exclusions above describe what release one is.

**Amended 2026-12-24:** the owner approved a list of additions for the time after the launch: [ADDITIONS_AFTER_LAUNCH.md](docs/project/ADDITIONS_AFTER_LAUNCH.md). They add to what is described here and change none of it. None is part of release one, each still needs its own pull request and approval, and most are not built.

Order (ADR-0015 §2): urgent fixes; the reading-first screens; the import library with files and folders; backups, monitoring and production; sharing; offline reading; spending controls and consent; Ask POII; the connector; acceptance. Since 2026-12-06 the New look and the memory items come before acceptance, in the order of ADR-0023 §10. "Built for many users, switched on later" applies to every new table and check.

## 4. Journeys

### 4.1 Manual journey (M1, must pass with AI and peers off)

1. Paste or upload text or Markdown, or bring in a PDF or an office file (ADR-0025). The original is kept unchanged with exact locators (revision, character offsets, line/column, excerpt hash). For a PDF or an office file the original bytes are kept, and the text layer read from them is what is quoted; a passage also names its page, sheet or slide.
2. Create candidates by hand: fact, requirement, decision, question. Each cites one or more source spans.
3. Confirm, edit, reject or supersede candidates, with full history. Confirming creates an approval that names the approver, their authority and the exact antecedent being replaced, if any.
4. Set lifecycle status: proposed, decided, implemented, observed, unknown.
5. Full-text search, then open the original at the exact span.
6. See the current-decisions view, derived from approvals plus supersession.
7. Export a cited context pack (Markdown and JSON) that lists included, excluded and unavailable sources.
8. Back up the workspace and restore it into a clean install.

### 4.2 AI-assisted journey (M2, optional)

1. Choose a source (or span) and an action; see a preview of exactly what will be sent to which provider. Since 2026-11-30 the person chooses one of three consent modes: approve every message (the preview comes first), approve once per chat with a stated scope, or a standing approval. In the last two the preview binding stays and the exact disclosure is shown with each reply (ADR-0015 §11).
2. Sources marked "never send to AI" cannot be selected and never appear in a provider request or its logs.
3. The provider returns candidates. They stay candidates with attribution `ai_extracted` until a person confirms them.
4. Usage and remaining cap are visible. At the cap, AI actions stop and the manual path continues.

### 4.3 Connected journeys (M3)

Sign in through AccessLobby with explicit account linking; read-only API and MCP read tools; export to `AGENTS.md`/`CLAUDE.md`; import of selected ChatGPT and Claude export conversations; opt-in Claude Code hook capture; compatibility matrix; MindMesh execution-adapter contract (interface and documentation only).

The MCP read tools, the import of export conversations and the Claude Code hook already exist. R1 below brings reviewed bulk import and the remote connector into release one.

### 4.4 Reading, browsing, sharing and asking (R1, release one since 2026-11-30)

1. Open POII on Home, Files and folders or Ask POII (each person chooses; Home by default; Home replaced Start on 2026-12-06, ADR-0023 §4).
2. Bring in a conversation or document, or a whole export through the import library: read each item before importing it, choose what to bring in, then walk the review queue.
3. Read any source as a conversation or an article, meet its records marked in place, and confirm, edit, reject, set the stage or replace them there; mark a new suggestion by selecting text. Nothing overwrites: a confirmed record is replaced, never edited, and the source text never changes.
4. Read a decision's story and "the current picture", each linking back to the exact passage.
5. Browse projects and folders; organise with tags and rules; see what POII already holds (same file, same text, overlapping passages, same source).
6. Invite one more person as viewer or approver; share one item by a read-only link.
7. Read recently read items offline in the installed app.
8. Ask POII in the web app, or through Claude or ChatGPT with the connector, with answers cited to exact passages; propose, never confirm, from a chat.

The details, defaults and rules are in ADR-0015.

### 4.5 The New look, and memory, context and decisions together (N1, release one since 2026-12-06)

1. Meet one menu on every screen: New chat, "Search or jump to", Home, Waiting for review with its count, The current picture, All files and folders, Projects, Recent, then AI spending today and the person. A side menu on desktops, an icon rail on tablets, a drawer on phones.
2. Start from Home: the message box with "Look in" and the model, then "Where you stopped", then "Since your last visit".
3. Read anything in the one Reader, its details in a panel, including an item of an export that is not brought in yet. Read a JSON file as Read, Structure, Raw or Side by side; Raw is the original, byte for byte.
4. Ask POII "From my records" (cited, POII chooses what is read) or "Work with a model" (a chosen model, attachments, earlier chats on request and whole-file reads inside a scope the person approved, every read listed under "What was sent").
5. Bring in a PDF or an office file: the original is kept, a text layer is derived from it, and a passage is addressed by page or sheet.
6. Connect a tool and have its chats saved as they happen; the connection screen says what that tool can and cannot save.

Every list leads with what was said or the title, then the project and the date; kinds and states are plain words; ids, hashes and codes sit under "Technical details". The details, the order and the rules are in ADR-0023. Functions of earlier screens are kept: ten routes fold into others with redirects, and no fold removes a function.

## 5. Domain model

Identifiers are UUIDv7 (time-ordered, stable, generated by the API). Nothing is keyed by a mutable name.

| Entity | What it is | Key rules |
| --- | --- | --- |
| `workspace` | The private owner workspace. One in release one. | Every record belongs to exactly one workspace. Since 2026-11-30 every new table carries a workspace id and a creator ("built for many users, switched on later", ADR-0015 §8). |
| `actor` | A person, an AI assistant, an agent token or the system. | Only person actors can hold authority. Attribution and approval both reference actors, in separate fields. |
| `source` | An imported original: paste, upload or later import. | Immutable content via revisions. Carries `ai_allowed` (false = never send to AI), `archived_at`, origin metadata. Hard delete leaves a `source_tombstone` (id, content hash, deleted time) so exports can say "unavailable: deleted" and re-imports stay idempotent. |
| `source_revision` | One immutable version of a source's content. | Content, SHA-256, byte and line counts. A re-import with different content adds a revision; identical content is a no-op. For a file that is not text (ADR-0025 §2) the content is the text layer read from it, and the revision also records its original (SHA-256, size, media type; the bytes kept unchanged), the extractor and its version, and the read state (read, read in part, or not read with its reason), with a map of where each page, sheet, slide or heading sits in the text. For a file, identical means the same bytes; reading the same bytes with a newer extractor can add a revision with no new bytes. |
| `locator` | Where in a revision a span lives. Stored on `record_evidence`. | Revision id, start/end character offsets, start/end line, excerpt and excerpt hash; for a file that is not text also `place` (page, sheet and cells, slide, or paragraph under its heading), computed from the revision's map and never typed by a person or taken from an AI (ADR-0025 §3). If the revision changes, the excerpt is re-anchored by search and the result is labelled exact, moved or lost. |
| `record` | A fact, requirement, decision or question. | `review_state`: candidate, confirmed, rejected. `lifecycle_status`: proposed, decided, implemented, observed, unknown. Attribution: `stated_by_actor_id`, `stated_role` (owner, assistant, third_party, unknown), `statement_mode` (quoted, pasted, paraphrased, ai_extracted). Times: `recorded_at` (always known), `effective_at` and `observed_at` each with a status of known, unknown, not_applicable or conflicting. Supersession: `supersedes_record_id`; the reverse link is derived. |
| `record_version` | Snapshot of a record after each change. | Append-only. Change kinds: create, edit, confirm, reject, supersede, status. |
| `record_evidence` | Link from a record to a source span. | Role primary or supporting. Survives source deletion as "unavailable" with the original source id. |
| `approval` | A person with authority confirming a record. | `approved_by_actor_id`, `authority` (owner, delegated), `approved_at`, `antecedent_record_id` (what this replaces), note. Never created by a token actor. The only way a record becomes confirmed. |
| `audit_event` | Append-only log of every mutation. | Actor, action, target, time, request id. |
| `export_run` | A generated context pack or backup. | Format version, selection, manifest of included, excluded and unavailable sources, content hash. Rebuildable. |

Derived, rebuildable projections: full-text search (PostgreSQL `tsvector` generated columns), the current-decisions view, context packs, and later vectors.

Invariants enforced in the API and covered by tests:

- A record whose evidence includes any `ai_allowed = false` source is itself never sent to a provider.
- A confirmed record with a confirmed successor is never current.
- Deleting a source removes its content and search entries immediately and marks dependent evidence unavailable in every later export.
- Duplicate imports (same workspace, same content hash, same origin key) return the existing source; for a file that is not text, the same bytes (the original's SHA-256, ADR-0025 §6). Since 2026-11-30 the strictest "never send to AI" setting wins: a duplicate that arrives marked never-send makes the existing source never-send (never the reverse), and every arrival is recorded (ADR-0015 §6). Retried writes with the same idempotency key return the first result.
- An actor of kind `agent_token` can create candidates and read context but cannot create approvals, change review state to confirmed, or delete.

## 6. Ports and adapters

| Port | Release-one adapters | Later |
| --- | --- | --- |
| Identity | `local-owner` (single owner, development and standalone); local sign-in on Better Auth (ADR-0009) | AccessLobby OIDC with explicit linking; AccessLobby machine identities |
| Storage (originals and backups) | Local filesystem; S3-compatible | DonLoft |
| AI execution | Anthropic API; OpenAI API; `off` (manual only) | MindMesh routing |
| Search | PostgreSQL full-text | Vectors, rebuildable from sources |
| Queue | None (synchronous) until R1; then a PostgreSQL-backed job queue for imports, AI calls, exports and backups, with no new service (ADR-0015 §8, ADR-0017) | Redis/BullMQ only if PostgreSQL stops being enough |

Every port has one interface in `apps/api/src/ports/`, adapters in `apps/api/src/adapters/`, and a contract test that each adapter must pass.

## 7. Architecture and stack

- Monorepo with pnpm workspaces: `apps/api` (NestJS modular monolith, TypeScript), `apps/web` (Next.js app router, PWA), `packages/contracts` (shared types, zod schemas, export format).
- PostgreSQL 17. Drizzle ORM with SQL migration files generated by drizzle-kit and applied by one migration runner (`apps/api/src/migrate.ts`). Expand/contract only; see ADR-0003.
- Docker images per app, built in CI, pushed to GHCR, deployed by digest through `compose.dokploy.yaml`.
- Local development: `compose.yaml` runs PostgreSQL; the apps run with `pnpm dev`.
- Tests: `node --test` unit and integration tests (integration against a real PostgreSQL), Playwright smoke of the core journey.

## 8. Acceptance

Release one is done when all of the following pass on the three public fixtures with AI and peers switched off:

1. Every manual journey step (§4.1), end to end.
2. Restore into an empty install reproduces the workspace, including history and approvals.
3. A superseded decision never appears as current. Every derived item opens its source span. Context-pack citations resolve.
4. Pasted assistant text is never recorded as the owner's statement. An approval links to its exact antecedent.
5. Missing or conflicting dates stay explicit. Intent and observed reality can differ, and both are shown.
6. Instructions hidden inside sources never execute. Duplicate imports and retries are idempotent.
7. Access rules and token scopes hold on every interface. A token can propose but not confirm. Revocation takes effect immediately.
8. "Never send to AI" content never appears in a provider request or its logs. Deletion removes items from search and from future exports.
9. Caps stop AI calls at the limit. The manual path keeps working when providers or peers are down.
10. No secrets or private evidence in the repository, images, logs or artifacts.

Public fixtures (fictional or sanitized, in `fixtures/`):

1. `decision-chain`: a decision chain containing pasted assistant text and a supersession.
2. `intent-vs-observed`: an intended design versus the observed implementation.
3. `price-conflict`: two conflicting product prices from different sources and which one was approved, by whom.

Real data stays in the owner's private instances and never enters this repository.

Since 2026-11-30, release one acceptance also needs the R1 criteria and the engineering targets listed in ADR-0015 ("Targets" and the paragraph after it), including a first-use test with people who have never seen POII. `docs/release-one-status.md` maps each of them to its evidence as it lands.

Since 2026-12-06, release one is accepted only on the New look: the acceptance claims that name Start, the menu or a folded page are restated for Home, the one menu and the page each folded into, new claims are added for N1 (ADR-0023 §11), and the first-use test with people runs on the New look.

## 9. Release policy

Continuous deployment for routine changes; gated classes wait for the owner. The full policy, the gated classes and the safety rules are in [docs/release-policy.md](docs/release-policy.md). Path-based classification lives in `.github/release-policy/risk-classes.json`. The first production activation needs the owner's explicit activation phrase after staging is green, the restore drill has passed and the secrets are set.

## 10. Milestones

| Milestone | Content | Estimate (revised after M0) |
| --- | --- | --- |
| M0 Foundation | This baseline, ADRs, repository seed, CI, owner setup list. | Done 2026-10-09. |
| M1 Local manual journey | §4.1 on local Docker PostgreSQL, fixtures, backup/restore, dogfooding on the owner's private instance. | 1–3 working days of agent sessions. |
| M2 AI-assisted alpha on staging | AI port with Anthropic and OpenAI adapters, previews, caps, local sign-in, scoped tokens, staging on Dokploy with continuous deployment, backups and restore drill, health and version endpoints. | About 1–2 weeks, paced by the owner's setup tasks. |
| M3 Connected and portable | AccessLobby OIDC, read-only API and MCP read tools, exports to agent files, selected conversation imports, hook capture, compatibility matrix, MindMesh adapter contract. | Continuous increments after release one. |
| R1 Readable, shared and connected (added 2026-11-30) | §4.4: reading-first screens, import library and review, files and folders, organising and recognition without AI, backups at any size, production, basic sharing, offline reading, spending controls and consent, Ask POII, the remote connector; in the order of ADR-0015 §2. | About 6 to 8 weeks of agent work in small PRs, paced by the owner's reviews of gated PRs and the owner steps (backups, Cloudflare, production). |
| N1 The New look, and memory, context and decisions together (added 2026-12-06) | §4.5: the look, the menu and Home, the one Reader, the folded pages, the Ask screens in the new layout, the wording; then raw exports and JSON files, Home's two lists, the second Ask POII mode, files that are not text, and saving chats from connected tools; in the order of ADR-0023 §10. | Rough, given 2026-12-06: about two weeks of agent work for the look, the structure and the wording; about three to five more for the memory items, of which the second Ask POII mode, files that are not text and saving from connected tools are new work behind the screens and decide the date. Paced by the owner's reviews of gated PRs. |

## 11. Repository conventions

- Read `AGENTS.md`, `SOURCE-OF-TRUTH.md`, `CURRENT-WORK.md` and this file before editing.
- Trunk-based work: small PRs, squash merges, every change through a PR. `CURRENT-WORK.md` records what was actually tested, with exact SHAs and run links; mocked work is labelled mocked.
- `LIVE-ENVIRONMENT-FACTS.md` records observed deployments by digest, separately from CI results.
- No private evidence, real conversations, personal names, business data, credentials or `.env` files in Git, images, logs, artifacts or screenshots.
