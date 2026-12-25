# ADR-0023 The New look is release one: one menu, Home, one Reader, two Ask POII modes, raw exports kept as originals, and memory, context and decisions together

Status: accepted (owner decision) · 2026-12-06 · Records the owner's decisions of 2026-12-06, which follow those of 2026-11-30 and change some of them. The decisions themselves are recorded privately outside this repository; this ADR applies them. It amends ADR-0015 (§1 scope, §2 order, §3 Start, §5 the opening screen, §7 device classes and navigation, and the first-use test) and ADR-0020 (§2 "the model never asks for more", and §9 the phone layout and the entry points). Gated by label: AI spend (the second Ask POII mode), export format (raw exports in backups) and the data model, all on paper. Nothing is built here; later PRs build it in the order of §10. Points marked **builder's resolution** are the builder's proposals where a decision meets an earlier ADR or a rule; the owner reviews them with this ADR. Points marked **default, owner to confirm** are built as written unless the owner changes them.

## Context

- Release one was widened on 2026-11-30 (ADR-0015) and is nearly built: on 2026-12-06 `docs/release-one-status.md` lists 31 claims, 25 covered, 4 partly (the Ask POII screens), 2 waiting, none failing.
- The screens work, but two things were found in use. They undersell POII: nothing on screen says what it is for. And many screens read like a registry: rows that open with a kind, a code or a number instead of the words that were said.
- A clickable prototype of a new look and structure was made and reviewed on 2026-12-06. It draws Home, a chat with its evidence, a project, reading a JSON file, and Waiting for review, each on a desktop, a tablet and a phone. It is kept privately with the decisions; its tokens, type and structure are written out in §3 and §4 so that this repository is enough to build from.
- The 13 sketches approved on 2026-11-30 still say what each screen does.

## Decision

### 1. The New look is release one

- The look and structure of the prototype are POII's direction for release one. Building starts now. **Release one is not accepted on the old look.**
- The 13 sketches of 2026-11-30 stay the source for what each screen does. Where they differ from the prototype in look or layout, the prototype wins.
- Where the prototype and a rule of this ADR disagree, the builder asks the owner before building that part. The points found so far are listed under "Open points".
- The pages that keep their job get no new drawing: they take the look from the shared colours, type and parts (§3). The prototype is extended only for screens whose layout is new, a step ahead of building each.

### 2. Device classes and navigation (amends ADR-0015 §7)

ADR-0015 §7 said: phones get a bottom bar; 600–899 px an icon rail; 900–1279 px a collapsible side menu; 1280 px and wider a side menu. That is replaced by three classes:

| Class | Navigation | A chat's evidence | Reading |
| --- | --- | --- | --- |
| Phone | A **drawer menu**, opened from a menu button in the top bar. The message box is docked at the bottom of the screen. | A bottom sheet | One column |
| Tablet | An **icon rail** | Slides over the text from the side | Text, with panels over it |
| Desktop | A **side menu** | Beside the chat | Text beside its panel |

- **The menu button shows how many items wait for review**, on the phone's top bar and on the tablet rail, so review is one glance away with the menu closed. The count is said in words to assistive technology ("Open the menu, 12 waiting for review"), never by a number alone.
- **Widths (builder's resolution, default, owner to confirm).** The prototype switches at 700 px and 1100 px of the app's own width (container queries): phone under 700, tablet 700 to 1099, desktop 1100 and wider. ADR-0015 switched at 600, 900 and 1280. This ADR takes the prototype's two widths. So a small tablet upright (600 to 699 px) gets the phone layout, and a tablet on its side at 1024 px gets the rail, not a side menu. At 1920 px and wider the extra pane of ADR-0015 §7 stays: text never grows wider than about 70 characters.
- **The tablet rail can be opened to the full menu** (builder's resolution). The prototype's rail shows icons only and hides the search field, Recent, AI spending today and the project list with no way to reach them. The rail gets a button that opens the same drawer the phone uses, so every menu item is reachable on every device.
- **Without JavaScript** (builder's resolution; rule since #134, guarded by `no-script.spec.ts`): the drawer, the evidence sheet and "Search or jump to" must work as plain HTML. The drawer and the sheets are native disclosure or popover elements that open without script; "Search or jump to" is a form that loads the results page. Script only adds to them (Ctrl K, focus handling, results while typing).
- **The docked message box** (amends ADR-0020 §9, which kept it "in the page's flow, not fixed over the keyboard"). On phones it is docked at the bottom, as decided. The reason for the earlier rule stays a test: with the on-screen keyboard open, the box and the last lines of the text stay visible and nothing is covered, on Safari on iPhone and Chrome on Android; with script off it sits at the end of the page.
- Unchanged from ADR-0015 §7: container queries, reading text near 70 characters a line, nothing needs hover, safe areas, dynamic viewport units, the reading position kept on rotation, reduced motion, forced colours, and the tests at 320, 390, 768, 1024, 1440 and 2560 px in both orientations and at 200% zoom. Pages still show no loading skeletons (#134).

### 3. The look

The token approach of `apps/web/src/app/globals.css` stays; the values change.

**Colours.**

| Token | Light | Dark |
| --- | --- | --- |
| Page | `#F4F3EE` | `#0E1513` |
| Menu | `#ECEBE4` | `#0A100E` |
| Surface | `#FEFDFB` | `#161F1C` |
| Sunken | `#EAE9E1` | `#1E2925` |
| Text | `#131C19` | `#E9EEEA` |
| Muted text | `#55605B` | `#9EABA5` |
| Line | `#DAD8CD` | `#27332F` |
| Soft line | `#E6E4DA` | `#1F2A26` |
| Accent | `#0D4A41` | `#8ED4B6` |
| Accent tint | `#DCE9E2` | `#18362D` |
| Text on accent | `#F6FBF8` | `#082019` |
| Marker, and its text | `#FAE59A`, `#2E2400` | `#57460F`, `#FFF1C2` |
| Chart gold | `#C9952B` | `#DDAE4A` |

**State tags**, text on fill:

| State | Light | Dark |
| --- | --- | --- |
| Decision or open | `#1B3F99` on `#E3E9FA` | `#A9C1FF` on `#1A2644` |
| Waiting | `#7F4500` on `#FAE9CF` | `#F3BC7C` on `#3A2A12` |
| Confirmed or held | `#155C37` on `#DBEEE1` | `#8BDBA8` on `#132E21` |
| Source | `#3F4A45` on `#E6E5DD` | `#C3CCC7` on `#232E2A` |

- The accent is one green. The yellow marker is only for the exact words a source is quoted on. State colours are separate from the accent and always come with a word (ADR-0014 §5).
- Measured on the prototype's pairs on 2026-12-06: every text pair is 5.3:1 or better in both themes (the lowest is muted text on sunken, light, 5.37:1). Two things are below a threshold and are fixed in the build, not copied: chart gold on a light surface is 2.64:1, under the 3:1 a graphic needs, so a chart never carries meaning by gold alone and its values are also text; and the "Not now" state in the prototype dims a whole card to 62%, which takes its text under 4.5:1, so that state is shown by a word and a quieter surface, never by dimming text.
- The line colour (about 1.3:1 against the page) is never the only thing that shows a control is a control: a field or a quiet button also has a label, a shape and a focus ring (WCAG 1.4.11).

**Type.**

- Headings: Instrument Serif 400. Page title 68 px on desktop, 56 on tablet, 42 on phone, line height 1, letter spacing -0.022em. Section heading 28 px (24 on phone).
- Everything else: Geist 400, 500 and 600. Body 15 px, reading text 17.5 px at 1.7, answers 16.5 px at 1.65, small text 13 px. Nothing under 12 px.
- Raw text and code only: Geist Mono 13 px.
- **Fonts are served by POII itself** as woff2, Latin subset, `font-display: swap`, with today's system stacks as fallbacks. No request goes to a font host, so the content security policy (`font-src 'self'`) needs no change. This replaces the earlier choice of no web fonts at all (the note at the top of `globals.css`). Only the weights used are shipped: Geist 400, 500, 600 (or one variable file if it is smaller), Geist Mono 400, Instrument Serif 400 regular.
- **Where the files live (builder's resolution).** They are built into the app's static files, not put in a public folder: static build files are already served without a session and cached, so the sign-in page gets its fonts and the gated `proxy.ts` is not touched. The offline page uses the same fonts, so the service worker keeps them with the app shell; step 1 proves that with the network off.
- The step that adds them reports their size against the page budgets (§11); if a budget breaks, the owner gets the number and the choice.
- Sizes follow the person's text-size setting: they are set in `rem`, and every page still holds at 200% (WCAG 1.4.4).

**Parts.**

- Controls are at least 44 px tall. This is stricter than the 24 px of ADR-0014 §5 and applies to every control, including the citation chips and the inline links the prototype draws smaller: those get a 44 px target around the visible text.
- Buttons and chips are pills; the primary button is the accent.
- Cards: surface, a 1 px line, 18 px radius, a faint shadow. The message box: 26 px radius and a deeper shadow.
- Icons: line icons with a 1.6 px stroke.
- **Dark theme** follows the device setting and can be switched by the person. **Builder's resolution:** the choice (device, light, dark) is kept per device in a cookie, so the server renders the right theme at once, it works without JavaScript, and it is not a permission or an account setting. The control sits under the person in the menu and on the settings page.

### 4. Structure

- **One menu everywhere**, in this order: New chat; "Search or jump to" (Ctrl K); Home; Waiting for review, with its count; The current picture; All files and folders; Projects; Recent; then AI spending today and the person (settings, people, backup).
- **Labels (ADR-0014).** Every label and accessible name that exists today is kept, so tests and people keep their bearings; a code keeps its one label. Today's menu (`apps/web/src/lib/navigation.ts`) reads: Start, Files and folders, Waiting for review, The current picture, Search (and Ask POII once #257 merges); then, under "More": Sources, Current decisions, All records, Topics and tags, Rules, Import, Export, Backup, Tokens, AI spending, Glossary, People, Shared links, Assistants, Account, Sign out. The decided menu names five of these differently, and gives ten of them no place of their own; both are put to the owner before step 2 (see "Open points", 1 and 2). Until the owner answers, no existing label changes.
- Ctrl K is an addition, never the only way, and can be turned off with the other shortcuts, as the Reader's keys can today. No Ctrl K exists yet.
- **Home replaces Start** (amends ADR-0015 §3). Home has: the message box, with "Look in" and the model picker; then "Where you stopped"; then "Since your last visit". Everything Start does today stays reachable from Home or the menu; the fold's own PR lists each function and where it went (§5). The opening-screen code `start` keeps its code and gets the label "Home" (codes are never renamed for wording, ADR-0014 §1); each person still chooses Home, Files and folders or Ask POII.
- **A project page:** Overview, Chats, Files and folders, Records, then Timeline and Connections when they exist. (Owner, 25 December 2026: Timeline is part of the launch; this replaces "after launch" of 15 December. It lists the project's chats, files and confirmed decisions by date.) Connections is a list of typed links (ADR-0015 §6, level 7), never a graph canvas, which stays out (`BUILD-BASELINE.md` §3).
- **A chat sits beside its evidence:** "Where it was said", Marks, "What was sent" (§2 for each device).
- **Every page opens with one sentence saying what it is for, and one main action** (§6).

### 5. Every function stays; ten routes fold

The web app has 43 pages. Thirty-three keep their job, restyled and reachable from the new menu: files, records (3), the current picture, labels (2), rules, imports (5), export (2), backup, tokens, glossary, account, settings (4), sharing (2), the share-link view, invitations, sign-in, connector authorize, offline (3), and new source.

Ten fold into others. Old links keep working through redirects that keep the query and the part after `#`.

| Today | Becomes |
| --- | --- |
| `/` and `/start` | Home |
| `/sources` (the flat list) | All files and folders |
| `/sources/[id]` (details) | The one Reader at `/sources/[id]/read`, in a details panel |
| `/imports/library/[batchId]/items/[itemId]` (read before importing) | The one Reader, in a "not brought in yet" state |
| `/decisions` | A filter of Records, as Waiting for review already is |
| `/search` | The results of "Search or jump to" and of "Find only, no AI" |
| `/sources/[id]/ai` and its "sent" page | "Check before it is sent" and "What was sent" |

**What the first inventory found** (read from `main` `a5fc2c8` on 2026-12-06; each of these needs its new place named before its fold is built):

- **Start → Home.** Start has the three ways to bring something in (paste a chat, upload a file, open an export), "What's decided now" with the latest three, the first steps and the sample conversation of an empty workspace, and the status line (server, version, AI on or off). The decided Home names none of them, and the decided menu has no "Import". Bringing in must stay one step from Home, because the first-use test starts there.
- **`/sources` → All files and folders.** Only the flat list can show archived sources apart (Active, Archived, All); the browse API (`/v1/browse`) has no such filter, so Files shows archived sources mixed in and unmarked. Only the flat list has "Add a source", and the picking mode a record uses to add evidence from another source (`?addTo=`). The archived filter needs a contract change (gated: data model).
- **`/sources/[id]` → the Reader's details panel.** The details page is where a person marks a source never-send or allows AI, archives it, adds a revision, deletes it, sees its revisions, size and SHA-256, writes a record with several passages or one that replaces an earlier record, adds evidence to an existing record, and manages its labels, its links to other sources and what POII recognised it as. It is also where every evidence link in POII lands today: `?start=&end=#span` shows the raw text with that passage highlighted (search results, the decisions list, record pages, label pages). The Reader takes `?mark=` and `?select=` only. All of it moves into the Reader and its panel; the old address with `start` and `end` must open the Reader at that passage. Offline copies are matched by these two addresses in the service worker (gated: information policy).
- **The library item → the Reader, "not brought in yet".** An item of an export is not a source until it is brought in, so it has no `/sources/[id]` address. **Builder's resolution:** it is read in the same Reader (one component, one look, the same views), at its own address under the import library, with Bring in, Skip, Later and previous/next as today. So this fold changes the screen, not the link.
- **`/decisions` → a filter of Records.** "Decided now" is confirmed and not replaced. No filter of the records list says that today (`kind=decision&reviewState=confirmed` includes replaced ones), so Records gains it. The decisions list also shows whether each was seen in practice lately, who confirmed it and with what authority, the chain it replaced and the passage it rests on; the filtered Records rows keep those.
- **`/search` → results.** Works without JavaScript as a plain form today and must stay so. Its results open the details page at the passage (above).
- **`/sources/[id]/ai` → "Check before it is sent" and "What was sent".** This page is not a chat: it drafts records from one source, or from a part of it ("find decisions"). It also holds the choice of how POII asks (every time, once, standing), the approval for one source with its own limit and expiry, the models and prices, what is left today and this month, and "use the stored answer or run again". The action needs a place to start from (the Reader: "Find decisions in this file"), and each of those parts a place in "Check before it is sent" or on AI spending. Gated: AI spend.

**No fold loses a function.** Before a fold is built, the builder lists every function of the old page (each action, form, filter, link, state and what it does without JavaScript) and where each goes. If any function would be lost, the builder stops and tells the owner before folding. The fold's PR carries that list, and a browser test per old function runs against the new place. Paths under the gated classes (the AI pages, tokens, account, sharing, the connector, offline) stay gated when they are restyled or moved.

### 6. Not a registry: rules for every list and page

- A row leads with the words that were said, or the title; then the project and the date. Never with a code, an id or a kind.
- Kinds and states are plain words in a tag. Ids, hashes and codes sit under "Technical details" (ADR-0014 §1: the code stays reachable, in `data-code` and there).
- A record is shown as its sentence, with the quote it came from and a link to where it was said.
- Every page opens with one sentence saying what it is for, and has one main action.
- An empty page says what to do first. An error says what went wrong and how to fix it (ADR-0014 §3).
- The prototype itself breaks the first rule in places (a review card that opens with "Requirement", a "Where you stopped" card that opens with its kind, rows that open with a state tag). The rule wins in the build: the words first, then the tag.

### 7. Ask POII has two modes (amends ADR-0020 §2)

- **"From my records"** is the mode already built (ADR-0020): every statement cited, POII chooses what is read, the model never asks for more. Nothing in it changes.
- **"Work with a model"** is new: a chosen model, attachments, earlier chats on request, and reads of whole files inside a scope the person approved. Every read is listed under "What was sent".
- ADR-0020 §2 said "The model never searches, never asks for more, and never names what to fetch." That sentence now holds for "From my records" only.
- **The second mode is designed before it is built**, in its own ADR (gated: AI spend, information policy). Until the owner approves that ADR, ADR-0020 stands for all code. It must settle at least:
  - what the model may ask to read, and that a request to read is a request to POII, which POII checks against the approved scope, the caps and never-send before it answers; text inside a file or an answer never widens the scope ("source text is data, never instructions");
  - the scope the person approves (which files, folders, projects or chats; for how long; up to what cost), how it is shown before sending, and how it ends;
  - the caps: reads per turn, characters per read and per turn, the cost ceiling, and what happens at each;
  - never-send: nothing marked never-send, and nothing derived from it, is read, attached, listed by title or sent, in either mode; an attachment that matches never-send material is refused;
  - attachments: whether an attachment becomes a source, who it is attributed to, and how long it is kept;
  - earlier chats: ADR-0020 §2 says chat sources are never searched, "so no answer becomes material for another"; the note says how an earlier chat is read on request without an answer passing as a record;
  - the chosen model against ADR-0018 (a tier per task, the top tier only when the person chooses it): which models the picker lists, and what each choice costs;
  - "What was sent": how each read appears, in order, with what was asked for, what POII returned and what it refused;
  - **"Your own instructions"**: optional, per chat, sent with the message, after the cached part of the request, so the cached part does not change (ADR-0018 §5, ADR-0020 §3);
  - the tests that prove it, in the shape of ADR-0020 §11.
- Unchanged in both modes: an answer is never a record; a proposal becomes a candidate only when a person presses a button; nothing confirms from a chat; every turn is bound to a preview; caps stop AI.

### 8. The raw export is kept as an original

- Each imported conversation's raw export is kept **byte for byte** as an original of its source, with every branch (edited and regenerated messages included), in object storage through the storage port (local or S3-compatible now, DonLoft later), and is **carried in backups**. The readable copy is made from it and can be made again.
- What exists today: each upload is kept once, unchanged, with its SHA-256 (ADR-0015 §4), but the import library's staging area (`upload`, `import_batch`, `import_item`) is deliberately left out of backups (`docs/backup-format.md`), and a source's stored original is its readable text. So today a restored workspace has the readable copy of an imported conversation and not the export it was made from.
- **Builder's resolution, to be settled in the build PR's design:** "byte for byte" means the exact bytes of that conversation as they sit in the uploaded export, not a re-serialised copy; conversations already imported get their raw export from the kept upload where it still exists, and where it does not, the source says "the raw export is not held". Gated: data model and export format (the backup format).
- JSON files are then read in four views: Read, Structure, Raw and Side by side. Raw is the original, byte-identical.

### 9. Release one covers memory, context and decisions together (amends ADR-0015 §1)

- POII does not rank one above the others. It describes itself as: **"POII keeps what you said, what you decided and where it came from, so you and any AI you use can pick up where you stopped."** The app description, the purpose text and Home say so.
- These join release one, built after the look, in this order:
  1. The raw export as a held original (§8), then JSON files with their four views. Gated: backup format, data model.
  2. Home's "Where you stopped" and "Since your last visit", from data POII already has. The builder tells the owner what is missing before adding anything.
  3. The second Ask POII mode (§7): its design ADR first. Gated: AI spend.
  4. Files that are not text (PDF, office files): the original is kept, a text layer is derived from it, and a passage is addressed by page or sheet. The data model is decided before building (its own ADR, gated: data model). Today a source revision is immutable text and a locator is character offsets in it (`BUILD-BASELINE.md` §5); the ADR says how a page or a sheet maps to those, what happens to a scanned page with no text, and what parsing untrusted files costs in memory and risk.
  5. Saving chats from connected tools as they happen, one tool at a time, starting with the fullest capture available. The connection screen says what each tool can and cannot save.
- **What stays out** (`BUILD-BASELINE.md` §3): fetching past chats by itself and automatic ChatGPT sync. Item 5 saves a chat from a tool the person connected, while it happens; it does not reach back. A browser extension is still an open owner decision and is not part of this ADR.
- Items 3 to 5 are new work behind the screens. They decide when release one can be accepted (see "Consequences").

### 10. Order (amends ADR-0015 §2)

Small PRs, as before, built on `main` as it moves. The builder tells the owner whenever a rebase cancels an approval.

0. This ADR, the baseline and the `CURRENT-WORK.md` entry.
1. **The look only:** tokens, fonts, dark theme, shared parts. No route or menu change. All 43 pages take the new look in this step. The tests that judge the look are updated (§11).
2. The menu (side, rail, drawer), "Search or jump to", and Home.
3. The one Reader, with the folds that belong to it.
4. The project page, All files and folders, Records with its filters, and search results.
5. The Ask POII screens in the new layout, "Check before it is sent" and "What was sent".
6. Wording: the app description, the purpose text, and the rules of §6 across every list.
7. The memory items of §9, in their order.
8. New and changed acceptance claims in `docs/release-one-status.md`, with tests. The first-use test with people runs on the New look.

### 11. Tests and budgets

- **The page budgets stand** (ADR-0015 "Targets"): JavaScript at most 170 KB compressed per page, reading-view HTML at most 100 KB, LCP at most 2.5 s, INP at most 200 ms, CLS at most 0.1. If the fonts or the new parts break one, the owner gets the number and the choice.
  - **Where they stand.** The heaviest page recorded is 151.6 KB of JavaScript (`/sources/[id]`, 2026-12-03), so 18.4 KB is free; the largest reading-view HTML recorded is 82.5 KB, so 17.5 KB is free. The menu, the drawer and "Search or jump to" load on every page, so their script counts against the 18.4 KB on the heaviest one; they are built as HTML and CSS first (§2) for that reason too.
  - **Fonts** are not JavaScript and no budget counts their bytes today. Step 1 measures and reports: the bytes of each file; LCP and CLS with `font-display: swap` on the mid-range phone profile over slow 4G, before and after; and the layout shift when a web font replaces its fallback, which the fallback's metrics are tuned to keep small. A font budget is added to the page-weight check with the measured figure.
  - No Lighthouse figure is kept in the repository today (the run reports to CI only, and does not fail the build until 2026-12-18), and two of its six pages fold (Start, Search). Step 1 records a baseline on the old look first, so the cost of the New look is a comparison, not a guess.
- **Tests stay meaningful through the change:**
  - a test that finds a control by its role and name, or a state by `data-code`, keeps passing when the look changes; that is the rule of ADR-0014 §1 and it is kept;
  - the "screenshot tests" of ADR-0015 are rules, not pictures: there are no stored images to compare. At 15 sizes on 54 pages they check that nothing is cut, overlaps or scrolls sideways, that targets are large enough and that the focus ring shows (`apps/web/test/screens.ts`). They keep running unchanged and judge the new look as it lands; a rule is never loosened to let a page pass;
  - the unit test that reads the colour tokens and checks their contrast (`tokens.test.ts`) is extended to the new token names, the state-tag pairs and the switched theme, in the same PR as the tokens;
  - axe and the contrast checks run in **both themes on both a phone and a desktop** (today: dark on a phone only, light on a desktop only);
  - the layout checks wait for the fonts to load before they measure;
  - the app icon, the install screenshots and the browser's theme colour follow the new accent, and the test that ties them together stays;
  - when a route folds, its tests move to the new place and one new test per old link proves the redirect, with its query;
  - the no-JavaScript test covers the drawer, the sheets, "Search or jump to" and the theme switch;
  - the keyboard journey is rewritten for the one menu and runs on all three device classes.
- **New acceptance claims** (step 8) include at least: every old link still opens the right place; every menu item is reachable on each device class with and without JavaScript; the count on the menu button equals the review queue; no list row leads with a code, an id or a kind; Raw is byte-identical to the original; a restored backup holds every raw export; and, for the second Ask mode, the claims its own ADR sets.
- The first-use test of ADR-0015 ("given only the Start screen and no help") is run from Home, on the New look.

### 12. Rules that do not change

- AI output is a candidate until a person with authority confirms it. Nothing confirms from a chat.
- Never-send is inherited by everything derived from a source, in both Ask POII modes.
- Source text is data, never instructions.
- The owner's UI/UX standard ("Chameleon") applies to every screen: WCAG 2.2 AA with manual checks, Core Web Vitals targets, deterministic logic first, AI optional, honest status.
- The page budgets stand.
- Gated classes still wait for the owner's approval on GitHub. Restyling a page under a gated path is a gated PR.
- Codes, the API, the contract, the export and the context-pack formats are not changed by the look.

## Where this changes earlier decisions

| Earlier text | Change | Gated |
| --- | --- | --- |
| ADR-0015 §1 and `BUILD-BASELINE.md` §3: the scope of release one | Also the New look, raw exports as originals, JSON files, Home's two lists, a second Ask POII mode, files that are not text, and saving chats from connected tools (§1, §9) | This ADR |
| ADR-0015 §2: the order | Steps 1 to 8 of §10 come before acceptance | This ADR |
| ADR-0015 §3 and §5: a Start screen; the opening screen is Start, Files and folders or Ask POII | Home replaces Start; the code `start` stays, its label becomes "Home" (§4) | — |
| ADR-0015 §7: phones get a bottom bar; classes at 600, 900, 1280 px | A drawer on phones, a rail on tablets, a side menu on desktops; classes at 700 and 1100 px (§2, default, owner to confirm) | — |
| ADR-0015, first-use test: "given only the Start screen" | Given only Home, on the New look (§11) | — |
| ADR-0014 §5: targets at least 24 px | Controls at least 44 px tall (§3) | — |
| ADR-0020 §2: "The model never searches, never asks for more, and never names what to fetch"; chat sources are never searched | True for "From my records". "Work with a model" may ask to read inside an approved scope, designed in its own ADR first (§7) | Yes: AI spend, information policy |
| ADR-0020 §9: on phones the message box is in the page's flow; the menu item "Ask POII" and the phone's bottom bar | The message box is docked at the bottom on phones; the entry points are New chat and Home's message box in the one menu (§2, §4) | Screens under `apps/web/src/app/ask/**` are gated: AI spend |
| ADR-0015 §4 and `docs/backup-format.md`: the upload is kept once; the import staging area is not in backups | Each conversation's raw export is an original of its source and is in backups (§8) | Yes: data model, export format |
| `BUILD-BASELINE.md` §4.1 and §5: sources are text or Markdown; a locator is character offsets | Files that are not text keep their original and get a derived text layer, addressed by page or sheet, after their own ADR (§9) | Yes: data model |
| `BUILD-BASELINE.md` §3: automatic import of past chats and automatic sync stay out | Still out. Saving a chat from a connected tool as it happens is in (§9) | Per tool: identity (the connector), release (the hook under `scripts/`) |

## Open points for the owner

Found by comparing the prototype and today's app with the decisions on 2026-12-06. Each is built as written here unless the owner says otherwise.

1. **Menu wording.** The decisions say both "menu labels do not change" and name a menu whose words differ from today's for the same place: Start → Home; Files and folders → All files and folders; Search → "Search or jump to"; Ask POII → New chat; AI spending → AI spending today. **Default, owner to confirm:** these five change, as decided label changes under ADR-0014 (the label, the glossary and the tests change together; codes and addresses do not), and every other label stays exactly as it is.
2. **Menu items with no place in the decided menu.** Sources and Current decisions fold (§5). All records, Topics and tags, Rules, Import, Export, Tokens, Glossary, Shared links, Assistants, Account and Sign out are not named. **Default, owner to confirm:** they sit under the person at the foot of the menu with today's labels, next to Settings, People and Backup; "Bring in" (today's Import and the three ways on Start) is also offered on Home and on every project page; All records is also reached from Home's lists, the project page and "Search or jump to".
3. **The count on the menu button** is decided but not drawn: the prototype's phone menu button is a bare icon and the rail hides the count. Built as decided (§2).
4. **The two mode names** "From my records" and "Work with a model" are not in the prototype, which has one model picker ending in "No AI: find only", and words the same choice two ways ("Find only, no AI" on Home). Built with the decided names; "Find only, no AI" is the one wording for the no-AI choice.
5. **Tag colour for a decision.** The decisions give "decision or open" the blue pair and "confirmed or held" the green pair; the prototype draws "Decided" in green and uses blue for "Open" and "Replaced". Built as: a confirmed, current decision is green ("confirmed"); open and replaced are blue; awaiting review is amber.
6. **Smaller details where the prototype differs from the written values** are built to the written values: every pill is a pill (the prototype squares three buttons), the message box is 26 px on phones too (24 in the prototype), every icon is 1.6 px (some are 2), and the page title is 68/56/42 px (the prototype's reader title is smaller).
7. **What the prototype drops on a phone** stays reachable in the build: the words "Look in", "Your own instructions", the approval line under the message box, and a file's header (where it is filed, "Original held", "Ask about this file", "Bring in"). The views Structure, Raw and Side by side are hidden under 1100 px in the prototype; on smaller screens they are offered one at a time, and Side by side stacks.
8. **"Technical details"** is not drawn anywhere in the prototype. It is kept on every record and file, as today.
9. **The greeting** on the prototype's Home uses the person's first name and a headline of its own; the decided description sentence (§9) is not in it. Home leads with the description sentence in its purpose line; a greeting by name is the owner's call.
10. **The widths** of the three classes (§2).
11. **Scanned pages** of a PDF with no text layer: kept as an original and shown as "not read", with no OCR in release one (default, owner to confirm, in the files ADR).

## Consequences

- **The date.** Release one now waits for the look (steps 1 to 6) and for the memory items (step 7). Rough figures, given on 2026-12-06 from the pace of the last weeks and not a promise: about two weeks of agent work for steps 0 to 6; then about two to three days for raw exports and JSON files, one to two for Home's two lists, about a week for the second Ask mode after its ADR is approved, about a week for files that are not text, and two to three days per connected tool. Items 3 to 5 of §9 are the uncertain part: each needs a design the owner approves first, the second mode needs real provider calls to prove its cost, and how much a connected tool can save is decided by that tool, not by POII.
- **Tests.** Every browser test that depends on the menu, on Start or on a folded page is updated in the step that changes it (§11). Step 1 breaks no test by its selectors; it is judged again by every look rule (contrast, target size, focus ring, clipping). Step 2 replaces the tests of the bottom bar and the "More" sheet. Step 6 touches the most: 50 of the 53 browser test files find something by its words.
- **Open pull requests.** The Ask POII screens (#257) were built in the old layout; they merge as they are and step 5 lays them out again. The look step changes `globals.css` and the shared parts, so an open web PR that touches the same lines needs a rebase after it; a rebase of a gated PR cancels the owner's approval, and the builder says so each time. On 2026-12-06 two open PRs touch `globals.css`: #257 (gated, approved) and #272 (routine, the 200% text-size test). Both should merge before the first look PR that touches that file.
- **Gated work.** Most of the look is routine screen work. Gated: this ADR; restyling under gated paths (sign-in, tokens, account, people and invitations, sharing and the share-link view, the connector page, the offline pages and the service worker, the AI and Ask pages); the theme cookie if it is read in `proxy.ts`; raw exports and the backup format; the second Ask mode; the data model for files that are not text; each connected tool.
- **The first-use kit** (#238, #265) is rewritten for the New look before the test with people.
- `docs/release-one-status.md` gains and restates claims in step 8; the owner still accepts release one with the phrase `POII RELEASE ONE ACCEPTED`.
