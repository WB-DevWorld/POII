# Glossary: the words POII shows and the codes behind them

POII has two kinds of reader: people (the owner and staff) and programs (AI agents, scripts, the MCP server). They read the same records. ADR-0014 keeps them apart in one way only:

- **Codes** are what the API, the MCP server, context packs (JSON) and agents use: `reviewState: "candidate"`, `statedRole: "third_party"`. They are part of the contract in `packages/contracts`, never change for the sake of wording, and changing one is a gated change.
- **Labels** are what the web app shows people: "Awaiting review", "Someone else". Each code has exactly one label, defined only in `apps/web/src/lib/labels.ts`. The web app keeps the code next to the word (in the element's `data-code` and tooltip, and in each record's "Technical details").

This page lists every label with its code. `apps/web/test/labels.test.ts` fails when a label in the code is missing here, when a contract code has no label, or when two codes of a field share a label. To change a word, change `labels.ts` and this page in the same pull request. The in-app version is at `/glossary`.

## Words used everywhere

| Word on screen | What the API and agents call it | Meaning |
| --- | --- | --- |
| Source | source | A chat, document or note added to POII. Its original text is kept unchanged. |
| Revision | revision | A later version of a source. Earlier revisions are kept. |
| Record | record | A fact, requirement, decision or open question, quoting the passages it rests on. |
| Passage, quoted passage | evidence, span, locator | The exact text of a source that a record quotes, located by character offsets. |
| Awaiting review | candidate (`reviewState: "candidate"`) | Saved, not yet confirmed by a person with authority. |
| Confirm, confirmed by | confirm, approval | A person with authority agrees the record is right; name, authority and time are recorded. |
| Who said it | attribution (`statedBy`, `statedRole`, `statementMode`) | Where a statement came from. Never the same as confirming it. |
| Stage | lifecycle status (`lifecycleStatus`) | Where the thing the record describes stands: proposed, decided, implemented, seen in practice. |
| Replace, replaced by, replacement | supersede, superseded by, successor (`supersedesRecordId`) | A new record takes over from an earlier one once confirmed; the earlier one is kept but stops being current. |
| Check again, due for a check | review (`POST /v1/records/:id/reviews`, `GET /v1/reviews/due`) | A person with authority looks again at a record that counts now, says how it held up and when to look next. A check never changes the record or what counts now. Off unless `POII_REVIEWS_ENABLED=true`. |
| Put to a vote, vote | poll, vote (`POST /v1/records/:id/polls`, `POST /v1/polls/:id/vote`) | A record waiting for review is put to the people who can confirm it; each agrees, disagrees or abstains, with a reason. A vote never confirms or rejects the record: one person with authority still confirms it. Off unless `POII_VOTES_ENABLED=true`. |
| Related records | related (`GET /v1/records/:id/related`) | The records one record replaces or is replaced by, and those quoting the same sources or carrying the same confirmed labels. Only shows links POII already holds. Off unless `POII_RELATED_RECORDS_ENABLED=true`. |
| True from | effective time (`effectiveAt`) | When the statement started to hold. |
| Seen in practice | observed (`observedAt`, lifecycle `observed`) | When someone saw it to be true in reality. |
| Saved in POII | recorded time (`recordedAt`) | When the record was saved. |
| Context pack | context pack (`poii.context-pack`) | An export of records with their quoted evidence, for a colleague or an AI agent. |
| Original, text read from the file | original (`revision.original`), text layer (`contentText` of a file), place (`Locator.place`) | A PDF or an office file is kept unchanged as its original, which signed-in people can download. What POII quotes, searches and marks is the text it read from the file; a passage of a file says where it is: page 4, sheet Prices, B2:D9, slide 7, or paragraph 12 under its heading. |
| Never send to AI | `aiAllowed: false` | The source and every record quoting it are never sent to an AI provider or put in an export for an AI. |
| Stored answer, already done | stored result (`ai_result`, `reuse`) | An AI answer POII keeps for exactly the same text, model and instructions, for 90 days, shared in the workspace. Using it again sends nothing and costs nothing; its drafts wait for review like any other. Never kept for material marked never send to AI. |
| Project, folder | project, folder (`parentFolderId`) | A way to find sources in Files and folders. Projects sit at the top; folders nest inside a project. |
| File it in, take out | filing (`POST /v1/filing`, `POST /v1/filing/remove`) | Put a source in a project or folder, or take it out. The source and its records never change. |
| Home project | `isHome` | The one project a source mainly belongs to, among the projects it is filed in. |
| Archived project, Archived projects | `archivedAt` (`PATCH /v1/projects/:id` with `archived`) | A project put away. It keeps its folders and what is filed in it, and stays to browse under "Archived projects" at the end of Files and folders; nothing new can be filed in it. |
| Already in POII | recognition (`GET /v1/sources/:id/recognition`) | What POII already holds of a text: the same bytes, the same text, shared paragraphs and messages, or the same source by link, DOI, ISBN, or title and author. Recognition only links; it never merges, changes or deletes anything. |
| Link between sources | link (`POST /v1/links`, `kind`) | How two sources relate: same as, replaces, supports, contradicts, mentions, comes from. A link never changes either source. |
| Topic, tag, mention | label (`kind`) | A label on a source, a passage or a record. Topics form one shared tree with synonyms; tags are quick labels of your own; mentions name a person, app, technology, organisation, link or publication. |
| Broader topic, narrower topic | `parentLabelId` | Where a topic sits in the tree: under its broader topic, above its narrower ones. |
| Synonyms | `synonyms` | Other names for a label. Searching for a synonym finds the label. |
| Merge | `POST /v1/labels/:id/merge` | One label goes into another of the same kind. Everything labelled with it moves over, and its name becomes a synonym. |
| Make it a topic | promote (`kind: "topic"`) | A tag becomes a topic in the shared tree. |
| Download topics (SKOS) | `GET /v1/labels/topics.ttl` | The topic tree as a SKOS file (Turtle), for other tools that read thesauri. |
| Suggestion | assignment with `state: "suggested"`; `organise_suggestion` (`GET /v1/suggestions`) | A label, a new label or a filing that an agent or an AI suggested, dashed on screen. Only a person with authority confirms or rejects it; a rejected suggestion does not come back. |
| All suggestions | `GET /v1/suggestions`, `POST /v1/suggestions/decide` | Every suggestion waiting for a decision, at `/suggestions`, to confirm or reject one by one or several at once. |
| Rule | organise rule | When a source matches (its export project, words in its title, how it came in), file it in a project or folder and add a label. It applies at once and then to every new source. |
| By rule | `madeBy: "rule"`, `filedByRule` | What a rule did. Undoing the rule takes out exactly that, and nothing a person did. |
| Owner | role `owner` (`workspace_member`) | The one person who runs the workspace. Can do everything, including inviting and removing people. Never invited, never removed. |
| Approver | role `approver` | An invited person who reads, proposes, and confirms or rejects records. Their approvals carry authority `delegated` and name them. Uses AI only when the owner allows it (ADR-0022), within their own daily limit and never with a standing approval. Cannot delete, back up, restore, change rules, merge or archive labels, or manage tokens or people. |
| Viewer | role `viewer` | An invited person who can only read. |
| Invitation | invitation (`POST /v1/people/invitations`) | A one-time link the owner gives someone to join with a role. Valid for 7 days, used once, can be withdrawn. |
| Remove (a person) | `DELETE /v1/people/:actorId`, `removedAt` | Ends a person's access at once: their sessions end and their next request is refused. What they did stays, with their name. |
| AI allowance | `aiAllowance`, `PUT` and `DELETE /v1/people/:actorId/ai-allowance` | The owner lets one approver use AI, with the password entered again: a daily limit per provider of their own (the workspace’s limits apply too, and the first reached stops), and Most capable only if allowed. Off unless the owner turns it on; taking it away stops their next AI call. |
| Assistant (on the Assistants page) | connector client (`POST /v1/connector/clients`), client ID | An assistant such as claude.ai or ChatGPT that the owner registered, so it can reach POII through the connector as a remote MCP server once a person allows it. Its client ID goes into the assistant's connector settings. Disabling it revokes every connection it has. |
| Connection | connector grant (`connector_grant`, `DELETE /v1/connector/grants/:id`) | One person allowed one assistant. Its calls are recorded as "‹name›, through the connector". Revoking it stops it on its next request; connecting again makes a new connection. |
| Work app | `/v1/connector-apps`, `connector_app` | GitHub, Slack, Jira, Google Drive or a mailbox that POII reads into sources, from the places the owner names, once the owner connects it. POII never writes to it. Not an Assistant, which reads POII. |

## Codes and their labels

### Kind of record

API field: `kind`

| Shown as | Code | Meaning |
| --- | --- | --- |
| Fact | `fact` | Something that is or was true. |
| Requirement | `requirement` | Something that must be true or must be done. |
| Decision | `decision` | A choice that was made. |
| Open question | `question` | Something not yet answered or decided. |

### Review

API field: `reviewState`

| Shown as | Code | Meaning |
| --- | --- | --- |
| Awaiting review | `candidate` | Saved, but nobody with authority has confirmed it yet. Agents and exports treat it as unconfirmed. |
| Confirmed | `confirmed` | A person with authority confirmed it. The confirmation is recorded with name and time. |
| Rejected | `rejected` | A person with authority rejected it, with a reason. It is kept for history. |

### Stage

API field: `lifecycleStatus`

| Shown as | Code | Meaning |
| --- | --- | --- |
| Proposed | `proposed` | Suggested, not decided. |
| Decided | `decided` | Agreed, not yet carried out. |
| Implemented | `implemented` | Carried out or put in place. |
| Seen in practice | `observed` | Someone saw it to be true in reality, at the observed time. |
| Stage not known | `unknown` | Nobody has said where it stands. Not the same as "no". |

### Who said it: role

API field: `statedRole`

| Shown as | Code | Meaning |
| --- | --- | --- |
| Owner | `owner` | The workspace owner said it. |
| AI assistant | `assistant` | An AI assistant said or wrote it. Never counts as the owner speaking. |
| Someone else | `third_party` | A person other than the owner said it, such as a colleague or supplier. |
| Role not known | `unknown` | It is not recorded in which role it was said. |

### Who said it: how

API field: `statementMode`

| Shown as | Code | Meaning |
| --- | --- | --- |
| Exact quote | `quoted` | The words are quoted exactly from the source. |
| Pasted text | `pasted` | Text pasted in as it was, for example from a chat. |
| In other words | `paraphrased` | A summary or paraphrase of what the source says. |
| Drafted by AI | `ai_extracted` | An AI drafted it from the source. It stays awaiting review until a person confirms it. |

### Times

API field: `effectiveAtStatus, observedAtStatus`

| Shown as | Code | Meaning |
| --- | --- | --- |
| Known | `known` | The time is known and recorded. |
| Not known | `unknown` | Nobody has recorded the time. Not the same as "never". |
| Not applicable | `not_applicable` | A time does not make sense for this record. |
| Sources disagree | `conflicting` | Sources give different times. Each competing value is listed. |

### Evidence

API field: `evidence role`

| Shown as | Code | Meaning |
| --- | --- | --- |
| Main evidence | `primary` | The passage the record mainly rests on. |
| Supporting | `supporting` | A passage that backs the record up. |

### Quoted passage after a source changes

API field: `anchorResult`

| Shown as | Code | Meaning |
| --- | --- | --- |
| Passage unchanged | `exact` | The quoted passage is still in the source exactly as cited. |
| Passage moved | `moved` | The source changed; the passage was found at a new place. |
| Passage not found | `lost` | The source changed and the passage is no longer in it. Check the record. |

### Checked again

API field: `outcome` (`POST /v1/records/:id/reviews`; off unless `POII_REVIEWS_ENABLED=true`)

| Shown as | Code | Meaning |
| --- | --- | --- |
| Still holds | `still_holds` | Checked again: it is still true and still followed. |
| Partly holds | `partly_holds` | Checked again: some of it is still true; the note says what changed. |
| Did not hold | `did_not_hold` | Checked again: it is no longer true or no longer followed. Replace it if something else was decided. |
| Could not tell | `could_not_tell` | Looked again but could not tell whether it still holds. It stays due for a check. |

### Due for a check

API field: `reason` (`GET /v1/reviews/due`)

| Shown as | Code | Meaning |
| --- | --- | --- |
| Check date reached | `review_date` | The date someone set to check it again has come. |
| Not checked for a while | `unchecked` | Nobody has confirmed or checked it for the chosen number of days. |

### Vote

API field: `choice` (`POST /v1/polls/:id/vote`; off unless `POII_VOTES_ENABLED=true`)

| Shown as | Code | Meaning |
| --- | --- | --- |
| Agree | `agree` | Voted for confirming it as it stands. |
| Disagree | `disagree` | Voted against confirming it as it stands; the reason says why. |
| Abstain | `abstain` | Took part without voting for or against. |

### Related records

API field: `relations` (`GET /v1/records/:id/related`; off unless `POII_RELATED_RECORDS_ENABLED=true`)

| Shown as | Code | Meaning |
| --- | --- | --- |
| Replaces | `replaces` | This record takes over from the other one once confirmed. |
| Replaced by | `replaced_by` | The other record takes over from this one once confirmed. |
| Same source | `same_source` | Both records quote passages of the same source. |
| Same label | `same_label` | Both records carry the same confirmed label. |

### History

API field: `changeKind`

| Shown as | Code | Meaning |
| --- | --- | --- |
| Created | `create` | The record was saved for the first time. |
| Edited | `edit` | Wording, attribution or times changed. |
| Confirmed | `confirm` | A person with authority confirmed it. |
| Rejected | `reject` | A person with authority rejected it. |
| Replacement linked | `supersede` | It was linked as the replacement of an earlier record. |
| Stage changed | `status` | Its stage or observed time changed. |
| Evidence changed | `evidence` | A quoted passage was added or removed. |

### Current decisions: last seen

API field: `staleness.label`

| Shown as | Code | Meaning |
| --- | --- | --- |
| Recently seen | `observed` | Someone saw it in practice recently. |
| Not seen lately | `stale` | Last seen in practice a while ago. Worth checking it still holds. |
| Never checked | `unknown` | Nobody has recorded seeing it in practice. |

### The current picture: still open

API field: `open questions` (derived: a confirmed question that nothing answered, or one awaiting review)

| Shown as | Code | Meaning |
| --- | --- | --- |
| Open | `open` | A confirmed question that nobody has answered or decided yet. |
| Awaiting review | `candidate` | Saved, but nobody with authority has confirmed it yet. Agents and exports treat it as unconfirmed. |

### Do your AI tools know?

API field: `state` in `GET /v1/records/:id/known-by` (files for coding agents and packs for AI)

| Shown as | Code | Meaning |
| --- | --- | --- |
| Up to date | `up_to_date` | Made after the record last changed, and it shows the record as it stands. |
| Out of date | `out_of_date` | Made before the record last changed, or it still shows a replaced record as current. Make a new one. |
| Withheld: never sent to AI | `withheld` | Left out on purpose: the record quotes a source marked "Never send to AI". |
| Not included | `not_included` | It does not hold this record: it was not chosen, or this kind of record never goes in. |

### Marks in the reading view

API field: `reviewState`, or replaced (a confirmed record with a confirmed successor: `supersededByReviewState: "confirmed"`)

| Shown as | Code | Meaning |
| --- | --- | --- |
| Awaiting review | `candidate` | Saved, but nobody with authority has confirmed it yet. Agents and exports treat it as unconfirmed. |
| Confirmed | `confirmed` | A person with authority confirmed it. The confirmation is recorded with name and time. |
| Replaced | `replaced` | Confirmed once, then replaced by a confirmed record. Kept for history; no longer current. |
| Rejected | `rejected` | A person with authority rejected it, with a reason. It is kept for history. |

### Ways to read a conversation

Not an API field: the Reader's address (`/sources/<id>/read?view=`). Offered for an imported conversation whose raw export POII holds (ADR-0023 §8).

| Shown as | Code | Meaning |
| --- | --- | --- |
| Read | `read` | The readable copy POII made from the conversation: its messages in order, with the marks on it. |
| Structure | `structure` | The raw export read as JSON and shown as a tree of its fields and lists, one part at a time. |
| Raw | `raw` | The raw export exactly as POII holds it, byte for byte as it sat in the export, shown as text. |
| Side by side | `side_by_side` | Read and Raw next to each other. |

### Raw export of a conversation

API field: `rawExport.state` (`GET /v1/sources/:id`); the Reader works it out for the version it shows from `original` and `textMadeBy`.

| Shown as | Code | Meaning |
| --- | --- | --- |
| Raw export held | `held` | POII holds the exact bytes of this conversation as they sat in the export, every branch included. The readable copy was made from them. |
| Raw export not held | `not_held` | POII holds the readable copy only: the conversation was brought in before raw exports were kept and its upload is gone, or it was sent to POII already read, without its file. |
| No raw export | `not_applicable` | Not a conversation brought in from a ChatGPT or Claude export, so there is no raw export. |

### A new readable copy

API field: `result.outcome` of the `source.revision_from_original` job (`POST /v1/sources/:id/revisions/from-original`), when a person asks for a new readable copy of a conversation from its raw export (ADR-0023 §8).

| Shown as | Code | Meaning |
| --- | --- | --- |
| New version made | `revision_added` | The current importer made other text from the raw export, so the new readable copy is a new version of the source. Marks moved with it where the words are the same. |
| Same text, no new version | `same_text` | The current importer makes exactly the text this version already holds, so no new version was made. POII notes that the current importer made it. |

### Structure: kinds of value

Not an API field: the six kinds of JSON value, as the Structure view names them.

| Shown as | Code | Meaning |
| --- | --- | --- |
| Fields | `object` | A group of named values (a JSON object). |
| List | `array` | Values in order (a JSON array). |
| Text | `string` | A piece of text (a JSON string). |
| Number | `number` | A number, as the export writes it. |
| True or false | `boolean` | A yes-or-no value (JSON true or false). |
| Empty | `null` | No value (JSON null). |

### Import library: compared with POII

API field: `existingState`

| Shown as | Code | Meaning |
| --- | --- | --- |
| New | `new` | POII does not hold this conversation yet. |
| Already in POII | `unchanged` | POII holds exactly this conversation; bringing it in again changes nothing. |
| Changed since | `changed` | POII holds an earlier version; bringing it in adds this one as a new version. |
| Older than POII’s copy | `older` | POII holds a later version of this conversation; nothing changes. |
| Deleted in POII | `deleted` | It was deleted in POII; bringing it in again does not bring it back. |

### Import library: your choice

API field: `decision`

| Shown as | Code | Meaning |
| --- | --- | --- |
| Not decided | `undecided` | Nobody has chosen what to do with it yet. |
| Bring in | `bring_in` | Chosen to be imported as a source. |
| Skip | `skip` | Chosen not to be imported. It stays in the library. |
| Later | `later` | Set aside to decide later. |

### Import library: imported

API field: `importStatus`

| Shown as | Code | Meaning |
| --- | --- | --- |
| Not imported | `not_imported` | Not imported yet. |
| Waiting to import | `queued` | Chosen and waiting for the import to reach it. |
| Imported | `imported` | Imported: it is a source in POII now. |
| Import failed | `failed` | The import could not bring it in; the reason is shown with it. |

### What an import did

API field: `importOutcome`

| Shown as | Code | Meaning |
| --- | --- | --- |
| New source | `created` | It became a new source. |
| New version | `revised` | It was added as a new version of the source POII held. |
| No change | `unchanged` | POII already held exactly this; nothing changed. |
| Older copy, no change | `older_revision` | POII holds a later version; nothing changed. |
| Skipped: deleted in POII | `deleted_skipped` | It was deleted in POII, so it was not brought back. |
| Same text already in POII | `duplicate_content` | POII already held the same text in another source; nothing new was stored. |

### Import library: an upload

API field: `status` (`GET /v1/import-batches`)

| Shown as | Code | Meaning |
| --- | --- | --- |
| Being read | `reading` | POII is still listing what is in the upload. Nothing is imported meanwhile. |
| Read | `ready` | POII has listed the conversations and documents in the upload; you choose what to bring in. |
| Could not be read | `failed` | POII could not read the upload. The file is kept as it arrived, and the reason is shown with it. |

### Import library: what an item is

API field: `kind` (`GET /v1/import-batches/:id/items`)

| Shown as | Code | Meaning |
| --- | --- | --- |
| Conversation | `conversation` | A chat from a ChatGPT or Claude export. |
| Document | `document` | A Markdown or text file that was uploaded. |

### Exports: what they are

API field: `kind` (`GET /v1/exports`). `agent_instructions` is not a stored kind: it is a `context_pack` run whose manifest format is `poii.agent-instructions`.

| Shown as | Code | Meaning |
| --- | --- | --- |
| Context pack | `context_pack` | Records with the passages they quote, as Markdown and JSON, for a colleague or an AI to read. |
| Agent instructions | `agent_instructions` | The current decisions and requirements as AGENTS.md and CLAUDE.md, for a coding agent in another repository. |
| Backup | `backup` | A backup of the whole workspace, listed with the other exports. It is made, downloaded and restored on the Backup page. |

### Context packs: why a source is in or out

API field: `reason` in a pack's manifest (`included`, `excluded`, `unavailable`). A plain string in the contract; these are the values the API writes.

| Shown as | Code | Meaning |
| --- | --- | --- |
| Quoted by a record | `cited` | A record in the pack quotes this source. |
| Archived | `archived` | The source is archived, so the pack leaves it out. |
| Not chosen | `filtered` | The pack was asked for chosen sources only, and this one was not among them. |
| Never sent to AI | `never_send_to_ai` | The pack is for an AI and the source is marked "Never send to AI", so it and the records quoting it are left out. Its title is withheld too. |
| Deleted | `deleted` | The source was deleted. POII kept a note that it existed, not its text. |
| No longer in POII | `not_found` | POII holds no source with this id any more. |

### People and programs

API field: `actor kind`

| Shown as | Code | Meaning |
| --- | --- | --- |
| Person | `person` | A human. |
| AI assistant | `ai_assistant` | An AI assistant such as ChatGPT or Claude. |
| Agent with a token | `agent_token` | A program or AI agent using an access token. |
| POII itself | `system` | A change POII made on its own, such as re-anchoring a passage. |

### Authority to confirm

API field: `authority`

| Shown as | Code | Meaning |
| --- | --- | --- |
| owner | `owner` | The workspace owner, who can confirm anything. |
| delegated | `delegated` | Someone the owner gave authority to confirm. |

### People: roles

API field: `role` (`GET /v1/me`, `GET /v1/people`)

| Shown as | Code | Meaning |
| --- | --- | --- |
| Owner | `owner` | Can do everything, including inviting and removing people. There is one owner, who cannot be removed. |
| Admin | `admin` | Does what an approver does and runs the team: invites and removes people, changes roles and reads the audit log. Cannot delete, back up, share links, use AI or change limits, and cannot make or change another admin. |
| Approver | `approver` | Reads everything, adds sources and records, and confirms or rejects them. Their confirmations are recorded as delegated and name them. Uses AI only when the owner allows it. |
| Viewer | `viewer` | Reads everything and changes nothing. |

### Audit log: what it is about

API field: `area` (`GET /v1/audit`; ADR-0016 §4). Shown on Audit log (`/settings/audit`), while it is on.

| Shown as | Code | Meaning |
| --- | --- | --- |
| People and access | `access` | Sign-ins, people, roles, invitations, tokens, connected assistants and settings. |
| AI | `ai` | What was sent to AI or refused, its limits and approvals. |
| What left POII | `out` | Exports, shared links, backups and restores, and downloads of the audit log. |
| Content | `content` | Sources, records, labels, files and folders, chats and background work. |

### Access tokens

API field: `token status`

| Shown as | Code | Meaning |
| --- | --- | --- |
| Active | `active` | The token works until it expires or is revoked. |
| Expired | `expired` | The token reached its end date and no longer works. |
| Revoked | `revoked` | A person stopped the token; it no longer works. |

### Shared links: what they show

API field: `kind` (`GET /v1/share-links`)

| Shown as | Code | Meaning |
| --- | --- | --- |
| Conversation | `conversation` | A conversation or document as it reads now, with the marks a person confirmed. |
| Story of a record | `story` | One confirmed record: what it says, who said it, who confirmed it, its quoted evidence and its history. |
| Current picture | `picture` | The decisions in force and the open questions, worked out each time the link is opened; for every project or one. |
| Context pack | `context_pack` | A context pack made on the Export page, as it was made. |

### Shared links: whether they open

API field: `state` (`GET /v1/share-links`)

| Shown as | Code | Meaning |
| --- | --- | --- |
| Open | `active` | Anyone who has the link can read the item until the link expires or is turned off. |
| Expired | `expired` | The link reached its end date and no longer opens. |
| Turned off | `revoked` | The owner turned the link off; it no longer opens. |

### Shared links: what opened them

API field: `client` (`GET /v1/share-links/:id/views`). POII keeps only this, never the browser's own description or the visitor's address.

| Shown as | Code | Meaning |
| --- | --- | --- |
| Browser on a computer | `browser_desktop` | Someone opened the link in a browser on a computer. |
| Browser on a phone | `browser_mobile` | Someone opened the link in a browser on a phone or tablet. |
| Link preview or robot | `bot` | A chat app making a preview of the link, or a program that reads pages by itself. |
| Something else | `other` | A program POII could not tell apart. |

### How a source came in

API field: `source kind`

| Shown as | Code | Meaning |
| --- | --- | --- |
| Pasted | `paste` | Text pasted into POII. |
| Uploaded file | `upload` | A file uploaded to POII. The file is kept exactly as it was. |
| Chat import | `import` | A conversation brought in from a ChatGPT or Claude export, or from the import library. |
| Ask POII chat | `chat` | A chat with Ask POII, kept as a source: your questions and its answers, each answer with the sources it used. |

### Saved views in Files and folders

API field: `view` (`GET /v1/browse?view=`)

| Shown as | Code | Meaning |
| --- | --- | --- |
| Decided now | `decided_now` | Sources quoted by a decision that is confirmed and current. |
| Waiting for me | `waiting` | Sources with suggestions still to confirm or reject. |
| Replaced decisions | `replaced` | Sources quoted by a confirmed record that a newer confirmed record replaced. |
| Never sent to AI | `never_sent` | Sources POII never sends, or anything taken from them, to an AI provider. |
| Not in a folder yet | `unfiled` | Sources not filed in any project or folder yet. They are kept and searchable all the same. |

### Where POII opens

API field: `openingScreen` (`GET /v1/me/settings`)

| Shown as | Code | Meaning |
| --- | --- | --- |
| Home | `start` | Opens on Home: ask, bring something in, carry on where you stopped, see what changed. |
| Files and folders | `files` | Opens on Files and folders: projects, folders and saved views. |
| Ask POII | `ask` | Opens on Ask POII: ask a question, answered from confirmed records first. |

### What you opened

API field: `kind` (`GET /v1/me/recent`). Home's "Where you stopped" says it of an item when it knows nothing closer (how a source came in, the kind of a record).

| Shown as | Code | Meaning |
| --- | --- | --- |
| Source | `source` | A conversation or a document in POII: pasted, uploaded or brought in from an export. |
| Record | `record` | A fact, requirement, decision or open question, quoted from where it was said. |
| Ask POII chat | `chat` | A chat with Ask POII: your questions and its answers. |

### Theme

Not an API field: the choice is kept on the device, in the `poii_theme` cookie, and belongs to no account. The switch is at the foot of the menu.

| Shown as | Code | Meaning |
| --- | --- | --- |
| As the device | `device` | Light or dark, as this phone or computer is set. |
| Light | `light` | Light colours, however the device is set. |
| Dark | `dark` | Dark colours, however the device is set. |

### Links between sources

API field: `kind` (`LinkView`, `POST /v1/links`)

| Shown as | Code | Meaning |
| --- | --- | --- |
| Same as | `same_as` | Both are the same source, for example one chat saved twice. It has no direction. |
| Replaces | `replaces` | One source takes over from the other, such as a newer version of a document. |
| Supports | `supports` | One source backs up what the other says. |
| Contradicts | `contradicts` | One source says something that goes against the other. |
| Mentions | `mentions` | One source refers to the other. |
| Comes from | `comes_from` | One source was taken or made from the other, such as a summary of a chat. |

On a source's page, a link reads from that source's point of view (`linkKindPhrases` in `labels.ts`):

| Code | This source is the from-source | This source is the to-source |
| --- | --- | --- |
| `same_as` | Same as X | Same as X |
| `replaces` | This replaces X | X replaces this |
| `supports` | This supports X | X supports this |
| `contradicts` | This contradicts X | X contradicts this |
| `mentions` | This mentions X | X mentions this |
| `comes_from` | This comes from X | X comes from this |

### Who made a link

API field: `madeBy` (`LinkView`)

| Shown as | Code | Meaning |
| --- | --- | --- |
| Linked by a person | `person` | A person with authority linked the two sources. The link counts at once. |
| Suggested by an agent | `agent` | A program or AI agent with a token suggested it. It waits for a person with authority. |
| Suggested by POII | `recognition` | When a source arrived, POII found the same text, or the same link, DOI, ISBN, or title and author, and suggested it. |
| Suggested by AI | `ai` | An AI suggested it. It waits for a person with authority to confirm or reject it. |

### What identifies a source

API field: `kind` (`RecognitionView.identifiers`, `sameSource[].identifiers`)

| Shown as | Code | Meaning |
| --- | --- | --- |
| Link | `url` | The web address it came from, cleaned: without http, www., tracking parameters and the like. |
| DOI | `doi` | A Digital Object Identifier, the number papers and reports are cited by. |
| ISBN | `isbn` | A book number, always written as ISBN-13. |
| Title and author | `title_author` | The title together with the author, when its origin names an author. |

### Kinds of label

API field: `kind` (`GET /v1/labels`)

| Shown as | Code | Meaning |
| --- | --- | --- |
| Topic | `topic` | A subject in one shared tree. A topic can sit under a broader topic and has synonyms. |
| Tag | `tag` | A quick label of your own. Tags can be merged, and a tag can become a topic. |
| Mention | `mention` | Names a person, app, technology, organisation, link or publication that comes up. |

### What a mention names

API field: `mentionType`

| Shown as | Code | Meaning |
| --- | --- | --- |
| Person | `person` | A person who is named. |
| App | `app` | An app or online service. |
| Technology | `technology` | A technology, tool or method. |
| Organisation | `organisation` | A company, team, club or public body. |
| Link | `link` | A web address. |
| Publication | `publication` | A book, article, paper or other publication. |

### A label on something

API field: `state` (`GET /v1/assignments`)

| Shown as | Code | Meaning |
| --- | --- | --- |
| Suggested | `suggested` | An agent or an AI suggested this label here. It waits until a person with authority confirms or rejects it. |
| Confirmed | `confirmed` | The label is on it: a person with authority put it there or confirmed it, or one of your rules did. |
| Rejected | `rejected` | A person with authority rejected this suggestion. It is kept, so the same suggestion does not come back. |

### Who put a label on

API field: `madeBy` (`GET /v1/assignments`)

| Shown as | Code | Meaning |
| --- | --- | --- |
| By a person | `person` | A person with authority put the label there. |
| By an agent | `agent` | An agent with an owner token suggested it. An agent only suggests. |
| By rule | `rule` | One of your rules put it there. Undoing the rule takes it out again. |
| By AI | `ai` | An AI suggested it when a person asked it to organise a source. It waits for a person with authority to confirm or reject it. |

### What a label is on

API field: `target` (`GET /v1/assignments`)

| Shown as | Code | Meaning |
| --- | --- | --- |
| On a source | `source` | The label is on a whole source. |
| On a passage | `passage` | The label is on an exact passage of one version of a source. |
| On a record | `record` | The label is on a record. |

### Kinds of suggestion

API field: `kind` (`GET /v1/suggestions`; ADR-0021). Nothing is created, labelled or filed until a person with authority confirms it.

| Shown as | Code | Meaning |
| --- | --- | --- |
| Label | `label` | A topic, tag or mention that exists, suggested for a source or one of its passages. |
| New label | `new_label` | A tag or mention that does not exist yet. Confirming it creates it and puts it on. |
| Filing | `filing` | A project or folder to file the source in. Confirming it files the source there, as filing by hand does. |

### Rules: when

API field: `condition` (`GET /v1/rules`). Every part given must hold.

| Shown as | Code | Meaning |
| --- | --- | --- |
| From an export project | `exportProject` | Conversations from this project of a ChatGPT or Claude export. |
| Words in the title | `titleContains` | The title contains these words, ignoring capitals. |
| How it came in | `sourceKind` | Pasted, an uploaded file, or a chat import. |

### Rules: then

API field: `action` (`GET /v1/rules`)

| Shown as | Code | Meaning |
| --- | --- | --- |
| File it in a project | `projectId` | Files the source in this project, marked as filed by rule. |
| File it in a folder | `folderId` | Files the source in this folder and its project, marked as filed by rule. |
| Add a label | `labelId` | Puts this label on the source, marked by rule. |

### AI models

API field: `tier` (`POST /v1/ai/preview`, `GET /v1/ai/status`; ADR-0018). Each provider has one model per tier; `docs/ai-models.md` lists them with their prices.

| Shown as | Code | Meaning |
| --- | --- | --- |
| Quick | `small` | The provider’s cheapest and fastest model, for organising and classifying. |
| Standard | `mid` | The everyday model. Finding decisions uses it unless a person chooses another. |
| Most capable | `top` | The provider’s strongest and most expensive model. Used only when a person chooses it, never by POII on its own. |

### AI tasks

API field: `task` (`POST /v1/ai/preview`)

| Shown as | Code | Meaning |
| --- | --- | --- |
| Finding decisions | `find_decisions` | Drafts candidate facts, requirements, decisions and questions from a part of one source. |
| Ask POII | `ask` | Answers a question from confirmed records first, citing each statement. It never confirms anything. |
| Organising | `organise` | Suggests projects, folders, topics, tags and mentions for the new passages of one source. It only suggests; a person confirms or rejects each one. |
| Work with a model | `work` | Answers in an Ask POII chat while the model asks POII to read files and earlier chats inside what you allowed. Every read is listed. It never confirms anything. |

### AI organising: what is sent

API field: `scope` (`POST /v1/ai/preview` with the task `organise`, `POST /v1/ai/organise/runs`; ADR-0021 §3)

| Shown as | Code | Meaning |
| --- | --- | --- |
| Only what is new | `new` | Only the passages no earlier organising request of this source covered, such as messages added since. The usual choice. |
| Everything again | `all` | Every passage of the source’s current text, organised before or not, for example after many new labels. |

### AI: how POII asks

API field: `consentMode` (`POST /v1/ai/execute`, `POST /v1/ai/run`, `GET /v1/ai/sent/:previewId`; ADR-0019). On screen an AI consent is "an approval": it is to send and to spend, never to confirm a record.

| Shown as | Code | Meaning |
| --- | --- | --- |
| Ask every time | `every_request` | POII shows exactly what it would send, and sends nothing until you press Send. |
| Ask once | `once` | You approve once for one source, within a stated scope and spending limit. POII then sends within it without asking again, and each reply shows what was sent. |
| Standing approval | `standing` | The owner approves, with the password, for the whole workspace within a stated scope, until it expires or is withdrawn. Each reply shows what was sent. |

### AI approvals: what they cover

API field: `subject.kind` (`GET /v1/ai/consents`, `POST /v1/ai/consents`; ADR-0019; `run`: `POST /v1/ai/organise/runs`, ADR-0021)

| Shown as | Code | Meaning |
| --- | --- | --- |
| This source | `source` | The approval covers the tasks it names in one source: finding decisions, with context records that quote it, or organising it. |
| This chat | `chat` | The approval covers one Ask POII chat: each question of it, within its limit and until it ends. |
| Whole workspace | `workspace` | A standing approval covers every source in the workspace. Material marked never send to AI is never sent, whatever an approval says. |
| This run | `run` | The approval covers one organising run: the requests of that run only, for the sources on its list, fixed when it was approved. It ends when the run finishes or is cancelled. |

### AI approvals: in force or not

API field: `state` (`GET /v1/ai/consents`; ADR-0019)

| Shown as | Code | Meaning |
| --- | --- | --- |
| In force | `in_force` | POII may send within it until it expires or is withdrawn. |
| Expired | `expired` | It reached its end. POII asks again. |
| Ended | `ended` | It was withdrawn or replaced, or POII ended it. POII asks again. |

### AI approvals: why they ended

API field: `endReason` (`GET /v1/ai/consents`; ADR-0019)

| Shown as | Code | Meaning |
| --- | --- | --- |
| Withdrawn | `withdrawn` | The person who gave it, or the owner, withdrew it. |
| Replaced | `replaced` | A new approval for the same provider and subject took its place. |
| Ended: never send to AI | `never_send` | Its source was marked never send to AI. Allowing the source again does not bring the approval back. |
| Ended: deleted | `subject_deleted` | Its source was deleted. The approval stays as history. |
| Ended: run finished | `run_finished` | Its organising run finished, or stopped. A new run asks again. |

### What was sent: why it is not shown

API field: `unavailableReason` (`GET /v1/ai/sent/:previewId`; ADR-0019)

| Shown as | Code | Meaning |
| --- | --- | --- |
| Now never send to AI | `never_send` | It was sent while it was allowed. The source or a record in it has since been marked never send to AI, so POII no longer shows it. |
| No longer held | `not_held` | The source, a record in it or the stored request is gone (deleted, or not in a restored backup), so POII cannot rebuild it. |
| Cannot be shown exactly | `changed` | What POII can rebuild does not match what was sent, byte for byte, so it shows nothing rather than something else. |

### AI approvals: why POII asks again

API field: `details.reason` of `409 consent_required` (`POST /v1/ai/run`; ADR-0019 §2). Nothing was sent; the page offers to approve again or to ask every time instead.

| Shown as | Code | Meaning |
| --- | --- | --- |
| No approval | `unknown` | There is no approval of yours in force for this: none was given, it was given before your current membership, or it is someone else’s. |
| Approval ended | `ended` | Your approval was withdrawn or replaced, or POII ended it because its source was marked never send to AI or deleted. |
| Approval expired | `expired` | Your approval reached the end of its time. Every approval has one, so a forgotten approval ends. |

### AI approvals: what they do not cover

API field: `details.reason` of `409 consent_out_of_scope` (`POST /v1/ai/run`; ADR-0019 §2). Nothing was sent; the page offers to approve again with the scope filled in, changed only where needed.

| Shown as | Code | Meaning |
| --- | --- | --- |
| Another task | `task` | The request asks for a task the approval does not name. A task added to POII later is never covered by an earlier approval. |
| Another provider | `provider` | The request goes to a provider the approval does not name. Each provider needs its own approval. |
| Another model | `tier` | The request uses a model (Quick, Standard or Most capable) the approval does not name. Most capable is covered only when named. |
| Model changed | `model` | The owner changed the model for that choice in the settings since the approval. |
| Prices changed | `price_version` | POII’s AI price table changed since the approval. |
| Outside the approval | `subject` | The request includes material the approval does not cover: another source, or a record that does not quote this source. |
| Over the approval’s limit | `ceiling` | What the approval has spent, plus the most this request could cost, would pass the approval’s own spending limit. |
| More to read than approved | `scope` | The chat may now read more than when you approved: a file, folder or chat was added to what it may read, or its limit per question was raised. Narrowing it never asks again. |

### AI approvals: approve again to keep using

API field: `needsRenewal` (`GET /v1/ai/consents`; ADR-0019 §9): an approval still in force that a request would find out of scope.

| Shown as | Code | Meaning |
| --- | --- | --- |
| Model changed | `model` | The model of a choice it names changed in the settings since it was given. Approve again to use the new model. |
| Prices changed | `price_version` | POII’s AI prices changed since it was given. Approve again at the new prices. |

### AI answers

API field: `outcome` (`POST /v1/ai/execute`, `POST /v1/ai/run`, `GET /v1/ai/consents/:id`, `GET /v1/ai/sent/:previewId`; ADR-0007)

| Shown as | Code | Meaning |
| --- | --- | --- |
| Answered | `ok` | The provider answered and POII read its answer. Every record drafted waits for a person to confirm it. |
| Answer unreadable | `malformed` | The provider’s answer was not in the agreed format, so no records were drafted. |
| Declined | `refused` | The provider declined the request, so no records were drafted. |
| Answer cut short | `truncated` | The provider stopped at the limit on the answer’s length, and its answer could not be read whole. |
| Provider error | `provider_error` | The provider answered with an error, for example too many requests at once. Nothing is counted for it. |
| No credit left | `out_of_credit` | The provider account has no credit left. Nothing was drafted or charged. |
| No answer | `network_error` | The provider could not be reached or did not answer in time. Whether it worked on the request is unknown, so the most it could cost stays counted. |

### AI costs: how they were found

API field: `basis` (`cost` of `POST /v1/ai/execute` and `POST /v1/ai/run`, `GET /v1/ai/consents/:id`, `GET /v1/ai/sent/:previewId`; ADR-0015 §11). A stored answer's cost then uses the same words (`costBasis` in `reuse`; ADR-0018 §6), never `not_billed`.

| Shown as | Code | Meaning |
| --- | --- | --- |
| Reported usage | `reported` | Worked out from the usage the provider reported, each part at its list price. |
| Estimate | `estimate` | The provider reported no usage, or the call is still on its way, so the most it could cost is counted. |
| Not billed | `not_billed` | The provider refused the request before working on it, so nothing is counted. |

### AI: an answer POII already holds

API field: `reuse` (`POST /v1/ai/execute`, `POST /v1/ai/run`; ADR-0018 §6). A preview names the stored answer in `reuse` (when it was made, what it cost then); "Ask every time" offers both choices, and under an approval POII uses the stored answer unless the person chooses "Run again instead".

| Shown as | Code | Meaning |
| --- | --- | --- |
| Use it | `true` | Use the answer POII already holds for exactly this text, model and instructions: nothing is sent and nothing is spent. Its drafts are made again, awaiting review, and suggestions rejected before are left out. |
| Run again | `false` | Ask the provider again, at the usual price, although POII holds an answer for exactly this request. A complete answer replaces the stored one. |

### Ask POII: what a chat draws on

API field: `scope.kind` (`POST /v1/chats`, `GET /v1/chats`; ADR-0020)

| Shown as | Code | Meaning |
| --- | --- | --- |
| Whole workspace | `workspace` | The chat may draw on every source and record in the workspace, except what is marked never send to AI. |
| One source | `source` | The chat draws only on one source and the records that quote it. |

### Ask POII: where a question stands

API field: `state` (`GET /v1/chats/:id`, `GET /v1/chats/:id/turns/:n`; ADR-0020; `to_check` and `stopped` ADR-0024, in chats that work with a model)

| Shown as | Code | Meaning |
| --- | --- | --- |
| Not sent | `unsent` | Your message is saved in the chat. Nothing has been sent yet. |
| Waiting for the answer | `waiting` | POII sent the question and is waiting for the answer. The page shows it when it comes. |
| Answered | `answered` | The AI answered. Every statement kept points to a checked source; nothing was confirmed. |
| Answered without AI | `answered_without_ai` | POII answered by itself with what it found, labelled, at no cost. Nothing was sent to AI. |
| No answer | `failed` | There is no answer, for the reason shown. Send again to try once more. |
| Waiting for you to check | `to_check` | The model asked to read more. Under Ask every time POII shows what it asked for and sends nothing until you choose. |
| Stopped at a limit | `stopped` | The question reached a limit before the model answered, for the reason shown. Nothing more was sent; what it read stays in the chat. |

### Ask POII: how far an answer covers it

API field: `coverage` (`GET /v1/chats/:id`; ADR-0020 §4)

| Shown as | Code | Meaning |
| --- | --- | --- |
| Answered | `answered` | What POII found answers the question. |
| Partly answered | `partly` | What POII found answers part of the question; the answer says what is missing. |
| Nothing found covers this | `not_covered` | Nothing POII found covers the question. POII says where it looked and never guesses. |

### Ask POII: what an answer drew on

API field: `label` of a chat's items, statements and citations (`GET /v1/chats/:id`; ADR-0020 §2). The first three are the words of the review and of marks in the reading view.

| Shown as | Code | Meaning |
| --- | --- | --- |
| Confirmed | `confirmed` | A person with authority confirmed it. The confirmation is recorded with name and time. |
| Replaced | `replaced` | Confirmed once, then replaced by a confirmed record. Kept for history; no longer current. |
| Awaiting review | `candidate` | Saved, but nobody with authority has confirmed it yet. Agents and exports treat it as unconfirmed. |
| From a source, not a record | `source` | A passage of a source that no record states. Nobody has confirmed it. |

### Ask POII: no longer sent

API field: `leftOut` (`POST /v1/chats/:id/turns/:n/preview`; ADR-0020 §3)

| Shown as | Code | Meaning |
| --- | --- | --- |
| No longer available to this chat | `left_out` | It is marked never send to AI now, so POII no longer sends it, or the answers that used it, in this chat. |

### Ask POII: how a chat works

API field: `mode` of a chat (ADR-0024 §1). Chosen when the chat starts and never changed (`409 chat_mode_fixed`); chats from before are `records`.

| Shown as | Code | Meaning |
| --- | --- | --- |
| From my records | `records` | Answers come from your confirmed records first, each statement citing a checked source. |
| Work with a model | `model` | The model asks POII to read files and earlier chats inside what you allowed, and may answer in its own words, labelled. Every read is listed. |

### Ask POII: files the model may read

API field: `scope.files.kind` of a chat that works with a model (`PUT /v1/chats/:id/scope`; ADR-0024 §3). Files attached in the chat are always included; never-send is never read.

| Shown as | Code | Meaning |
| --- | --- | --- |
| Only what I attach or name | `named` | The model may read only the files you attach to a message or name, up to 20. |
| This folder | `folder` | The model may read every file in one folder, as it is at each read: files added later are included. |
| This project | `project` | The model may read every file in one project, as it is at each read: files added later are included. |
| Everything except never-send | `workspace` | The model may list and read every file in the workspace, except what is marked never send to AI. |

### Ask POII: earlier chats the model may read

API field: `scope.chats.kind` of a chat that works with a model (ADR-0024 §7). Only your own chats, and never by search.

| Shown as | Code | Meaning |
| --- | --- | --- |
| No earlier chats | `none` | The model cannot read any earlier chat. |
| The chats I name | `named` | The model may read the earlier chats of yours that you name, up to 10. |
| All my chats | `mine` | The model may read any chat you started, except one that holds material marked never send to AI. |

### Ask POII: what a statement rests on

API field: `basis` of a statement in an answer that worked with a model (ADR-0024 §9), shown on the statement itself.

| Shown as | Code | Meaning |
| --- | --- | --- |
| From your records | `records` | The statement cites what the model read, and POII checked each quote against the text. |
| From the model, not from your records | `model` | The model’s own reasoning or knowledge. No source backs it; read it as a suggestion. |

### Ask POII: what a citation points to

API field: `label` of a citation (ADR-0024 §7), strongest first. The first four are those of "Ask POII: what an answer drew on"; an earlier chat is never a record.

| Shown as | Code | Meaning |
| --- | --- | --- |
| Confirmed | `confirmed` | A person with authority confirmed it. The confirmation is recorded with name and time. |
| Replaced | `replaced` | Confirmed once, then replaced by a confirmed record. Kept for history; no longer current. |
| Awaiting review | `candidate` | Saved, but nobody with authority has confirmed it yet. Agents and exports treat it as unconfirmed. |
| From a source, not a record | `source` | A passage of a source that no record states. Nobody has confirmed it. |
| From an earlier answer, not a record | `earlier_answer` | Something a model said in an earlier chat. It is an answer, not a record; cite a record or a source for anything that matters. |
| You wrote this in an earlier chat | `earlier_message` | Your own words in an earlier chat. Nobody has confirmed them. |

### Ask POII: what the model read

API field: `kind` of a read (ADR-0024 §2 and §6). Every read is listed under What was sent, sent or not.

| Shown as | Code | Meaning |
| --- | --- | --- |
| Attached by you | `attachment` | A file you attached to your message, sent with it from its beginning. |
| Listed files | `list` | The model asked what it may read here: titles, lengths and dates of files in scope, never their text. |
| Read a file | `read_file` | The model asked to read a file in scope, from a place it named. |
| Searched | `search` | The model searched inside what you allowed, with POII’s own search. Never-send material is left out. |
| Read an earlier chat | `read_chat` | The model asked to read an earlier chat of yours that you allowed, each part labelled by who said it. |

### Ask POII: how much of a read was sent

API field: `outcome` of a read (ADR-0024 §2)

| Shown as | Code | Meaning |
| --- | --- | --- |
| Sent whole | `whole` | All of it was sent. |
| Sent in part | `part` | Part of it was sent; POII says which characters. The model can ask for the rest. |
| Not sent | `refused` | Nothing of it was sent, for the reason shown. |

### Ask POII: why a read was not sent

API field: `reason` of a read (ADR-0024 §2). The model gets one line for the first three alike, so it cannot learn that a never-send file exists; you see which it was.

| Shown as | Code | Meaning |
| --- | --- | --- |
| Not sent: outside what you allowed | `out_of_scope` | The model asked for something outside this chat’s scope, or by a key POII never gave it. |
| Not sent: marked never send to AI | `never_send` | It is marked never send to AI, so POII did not send it or say that it exists. |
| Not sent: no longer there | `gone` | It was deleted, or you may no longer read it. |
| Not sent: POII has no text for it | `no_text` | POII kept this file but could not read its text, so the model cannot read it either. |
| Not sent: this turn’s limit | `limit` | The question had reached its limit of reads, characters or money, so the model was told to answer from what it had. |
| Not sent: you chose not to send it | `person_refused` | Under Ask every time you chose Answer without them. |
| Not sent: the request was not understood | `not_understood` | The model asked in a way POII does not take, so nothing was read. |

### Ask POII: how a step ended

API field: `endedAs` of a round of a chat turn (ADR-0024 §4 and §11). A step is one call to the model; a question takes at most five.

| Shown as | Code | Meaning |
| --- | --- | --- |
| Asked to read | `reads` | The model asked to read more before it answers; POII served what it allows in the next step. |
| Answered | `answer` | The model answered in this step. |
| Stopped at the limit | `limit` | The model still asked to read in the last step POII allows, or the next step would have passed the money limit. |
| Failed | `failed` | The call did not succeed, or POII could not use what came back. Nothing more was sent. |

### Ask POII: why a question stopped

API field: `failureCode` of a turn in state `stopped` (ADR-0024 §4)

| Shown as | Code | Meaning |
| --- | --- | --- |
| Did not finish in its steps | `work_round_limit` | The model still asked to read after the last step POII allows for one question. Nothing more was sent; Go on asks it to continue. |
| Reached its limit in money | `work_turn_limit` | The next step would have passed this question’s limit in money. Nothing more was sent; the cost so far is shown. |

### AI for approvers

API field: `state` (`aiAllowance` in `GET /v1/people`, `GET /v1/ai/allowance`; ADR-0022)

| Shown as | Code | Meaning |
| --- | --- | --- |
| AI allowed | `on` | The owner allows this approver to use AI, within their own daily limit for each provider and the workspace’s limits. |
| No AI | `off` | This approver may not send anything to AI. The owner can allow it on People. |

### AI limits: whose

API field: `scope` (`details` of `409 cap_reached`; ADR-0022)

| Shown as | Code | Meaning |
| --- | --- | --- |
| Workspace limit | `workspace` | The daily or monthly limit for an AI provider that applies to everyone in the workspace. |
| Own daily limit | `person` | The daily limit for an AI provider that the owner set for one approver. The workspace’s limits apply too. |

### Assistants: what they may do

API field: `scopes` (`GET /v1/connector/grants`; ADR-0015 §13). Shown on Assistants (`/settings/connector`); the consent page says the same in longer words.

| Shown as | Code | Meaning |
| --- | --- | --- |
| Read | `read` | Read the confirmed picture, search, records, quoted passages and context packs made for an AI. Material marked never send to AI stays withheld. |
| Save and suggest | `propose` | Save text as a new source and suggest records that quote an exact passage. Its suggestions wait for review by a person; it can never confirm them. |

### Assistants: connections

API field: `state` (`GET /v1/connector/grants`; ADR-0015 §13)

| Shown as | Code | Meaning |
| --- | --- | --- |
| Connected | `active` | The assistant can use POII on behalf of the person who allowed it, until someone revokes it. |
| Revoked | `revoked` | Someone revoked the connection or disabled the assistant; it stopped on its next request. |

### Assistants: how they were registered

API field: `registeredBy` (`GET /v1/connector/clients`; ADR-0015 §13)

| Shown as | Code | Meaning |
| --- | --- | --- |
| Registered here | `owner` | The owner registered it in POII, on the Assistants page. |
| Registered itself | `open_registration` | It registered itself while open registration was switched on (POII_CONNECTOR_OPEN_REGISTRATION). |

### Saved chats: from which tool

API field: `tool` (`GET /v1/captures/connections`, `GET /v1/captures/chats`; ADR-0026 §1). Shown on Assistants (`/settings/connector`).

| Shown as | Code | Meaning |
| --- | --- | --- |
| Claude Code | `claude_code` | Claude Code on your own computer, saving through POII’s hook. |
| Claude | `claude` | Claude on the web, the desktop app or a phone, saving through the connector when you ask it to. |
| ChatGPT | `chatgpt` | ChatGPT on the web, saving through the connector when you ask it to. |

### Saved chats: how a tool saves

API field: `way` (`GET /v1/captures/connections`; ADR-0026 §1)

| Shown as | Code | Meaning |
| --- | --- | --- |
| Saved by POII’s hook | `hook` | A small program POII ships runs on your computer after each message and sends it to POII. |
| Saved through the connector | `connector` | The assistant calls POII’s save tool through the connector, when you ask it to save the chat. |

### Saved chats: how faithful the words are

API field: `fidelity` (`GET /v1/captures/connections`, `GET /v1/captures/chats`; ADR-0026 §1). Also said in the first lines of every saved chat.

| Shown as | Code | Meaning |
| --- | --- | --- |
| Saved word for word | `exact` | The words exactly as they were typed and answered, less any line that looked like a secret, which is withheld and marked. |
| Retold by the assistant | `retold` | The assistant wrote its own copy of the chat into POII. POII cannot check these words against what was said. |

### Saved chats: connections

API field: `state` (`GET /v1/captures/connections`; ADR-0026 §5)

| Shown as | Code | Meaning |
| --- | --- | --- |
| Waiting for the first message | `waiting` | Connected; nothing has arrived from the tool yet. |
| Saving | `saving` | Chats from this tool are saved as they happen. |
| Stopped | `stopped` | Nothing more is saved from this tool. What was saved stays. |

### Saved chats: where a chat stands

API field: `state` (`GET /v1/captures/chats`, and the reply of `POST /v1/captures/messages`; ADR-0026 §11)

| Shown as | Code | Meaning |
| --- | --- | --- |
| Saving | `saving` | New messages of this chat are saved as they arrive. |
| Finished | `ended` | The tool said the chat ended. If it goes on, its new messages are saved here again. |
| Saving stopped | `stopped` | Saving was stopped for the tool this chat came from. What was saved stays. |
| Stopped at POII’s limit | `limit` | The chat reached the most POII saves for one chat. Later messages are counted, not saved. |
| Deleted in POII | `deleted` | Someone deleted this chat in POII. Its new messages are not saved; it is never brought back. |

### Saved chats: messages not saved

API field: `reason` (`refused` in the reply of `POST /v1/captures/messages`) and `notSaved` (`GET /v1/captures/chats`; ADR-0026 §8, §9)

| Shown as | Code | Meaning |
| --- | --- | --- |
| Not saved: changed after it was saved | `changed` | The tool sent this message again with other words. The first words stay. |
| Not saved: larger than POII’s limit | `too_large` | The message is longer than POII saves for one message. A note with its size stands in its place; nothing is cut silently. |
| Not saved: the chat was deleted | `deleted` | Someone deleted the chat in POII, so its new messages are dropped and counted. |
| Not saved: an answer without its prompt | `alone` | POII keeps an answer only when it follows a prompt that was typed, and this one’s prompt never arrived. |
| Not saved: the chat reached POII’s limit | `limit` | The chat already holds the most POII saves for one chat, so this message is counted, not saved. |

### Saved chats: why kept away from AI

API field: `neverSendReason` (`GET /v1/captures/chats`; ADR-0026 §6). Whether a chat is kept away from AI is its source’s own setting; this says why saving set it.

| Shown as | Code | Meaning |
| --- | --- | --- |
| Kept away from AI by its connection | `connection` | The tool was connected with "Keep chats from this tool away from AI". |
| Kept away from AI at the tool’s request | `tool` | The tool asked POII to keep this chat away from AI. A tool can only ask for more care, never less. |
| Contains a never-send passage | `passage` | A message in this chat contains a passage from a source marked never send to AI, so the whole chat is kept away from AI. |

### Saved chats: what a tool sends

API field: `saves` (`GET /v1/captures/chats`, and the capture request; ADR-0026 §3: the hook's `capture` setting)

| Shown as | Code | Meaning |
| --- | --- | --- |
| Prompts | `prompts` | The prompts the person sent are saved. |
| Answers | `answers` | The assistant’s final answers are saved. |

### Saved chats: new chats and AI

API field: `aiAllowed` of a connection (`GET /v1/captures/connections`; ADR-0026 §6). Chosen when a tool is connected on the Assistants page, with nothing preselected; afterwards it can only be tightened there. Each chat keeps the setting it was saved with.

| Shown as | Code | Meaning |
| --- | --- | --- |
| Keep chats from this tool away from AI | `false` | Each new chat saved from this tool is marked never send to AI. Only a person with authority can allow one later, in POII. |
| Chats from this tool may be sent to AI | `true` | New chats saved from this tool may be sent to AI, like any source that allows it. The tool, or a copied never-send passage, can still keep one away from AI. |

### Work apps: which app

API field: `settings.app` (`GET /v1/connector-apps`; ADR-0027)

| Shown as | Code | Meaning |
| --- | --- | --- |
| GitHub | `github` | Issues and pull requests of the repositories the owner names. |
| Slack | `slack` | Messages of the channels the owner names, with their threads. |
| Jira | `jira` | Issues of the Jira Cloud projects the owner names. |
| Google Drive | `google_drive` | Documents shared with the service account the owner made for POII. |
| Email | `email` | Messages in the mailbox folders the owner names. |

### Work apps: connections

API field: `state` (`GET /v1/connector-apps`; ADR-0027)

| Shown as | Code | Meaning |
| --- | --- | --- |
| Connected | `ready` | POII can read it, when someone asks or at its time. |
| Reading | `reading` | POII is reading it now, or is about to. |
| Needs attention | `needs_attention` | The app refused the key or a place. POII does not read it by itself until the owner changes the connection. |

### AI organising: why a suggestion was left out

API field: `dropped` (the reply of an organising request; ADR-0021 §6). Nothing of an item left out was stored.

| Shown as | Code | Meaning |
| --- | --- | --- |
| Not in the list sent | `unknown_ref` | It named a label, project or folder that was not in the list POII sent, or no longer exists. |
| Not a usable new label | `bad_new_label` | A new label must be a tag or a mention (with what it names), named on one line in at most 80 characters. |
| Not allowed there | `not_allowed_here` | A project or folder is for a whole source, never a passage, and the passage must be one of this source’s. |
| Quote not found | `quote_not_found` | The words it quoted as its reason are not in the passage it named. |
| Already there | `already_there` | The same label or place is already on it, or already waits there. |
| Rejected before | `rejected_before` | A person rejected the same suggestion there before, so it does not come back. |
| Duplicate | `duplicate` | The answer suggested the same thing twice; the one with the higher estimate was kept. |
| Over the limit | `over_limit` | One answer keeps at most 100 suggestions; the rest were left out. |

### Organising runs: each source

API field: `sources[].outcome` (the `result` of an `ai.organise_run` job, `GET /v1/jobs/:id`; ADR-0021 §9)

| Shown as | Code | Meaning |
| --- | --- | --- |
| Organised | `sent` | POII sent its new passages and stored what the AI suggested. Every suggestion waits for a person to confirm it. |
| Used an earlier answer | `reused` | An earlier answer for exactly the same text was used. Nothing was sent and nothing was spent. |
| Nothing new | `nothing_new` | Every passage of the source was organised before, so nothing was sent. |
| Skipped: never send to AI | `never_send` | The source was marked never send to AI after the run started, so it was skipped and nothing of it was sent. |
| Not organised | `failed` | The provider answered with an error, or its answer could not be read whole, or the source could not be read. Nothing was stored from that request, and its passages stay new. |
| Not reached | `not_sent` | The run has not reached this source yet, or it stopped first. Nothing of it was sent. |

### Organising runs: why they ended

API field: `stop` (the `result` of an `ai.organise_run` job, `GET /v1/jobs/:id`; ADR-0021 §9)

| Shown as | Code | Meaning |
| --- | --- | --- |
| Finished | `finished` | The run went through its whole list. |
| Stopped: limit reached | `cap_reached` | The daily or monthly AI spending limit was reached. Sources not reached were not sent. |
| Stopped: approval limit reached | `ceiling` | The run reached the spending limit of its approval. Sources not reached were not sent. |
| Stopped: approval withdrawn | `withdrawn` | The approval the run used was withdrawn or replaced. Nothing more was sent. |
| Stopped: approval expired | `expired` | The approval the run used reached its end. Nothing more was sent. |
| Stopped: no credit left | `out_of_credit` | The provider account has no credit left. Nothing more was sent. |
| Cancelled | `cancelled` | A person cancelled the run. Its approval ended with it, and nothing more was sent. |
| Stopped: approval does not cover it | `out_of_scope` | The approval no longer covers the run, for example because the model or the prices changed. Approve again to go on. |
| Stopped: AI not available | `unavailable` | AI, the provider or the tier could no longer be used, or the person who started the run may no longer use AI. Nothing more was sent. |

### Files: how much was read

API field: `reading.state` (`RevisionMeta.reading`, ADR-0025 §1)

| Shown as | Code | Meaning |
| --- | --- | --- |
| Read | `read` | POII read the text of the whole file. The layout, pictures and formatting are in the original, which is kept unchanged. |
| Read in part | `read_in_part` | Some pages, sheets or slides hold no text (they may be pictures or blank). POII kept them but did not read them: nothing on them can be found by search or quoted. |
| Not read | `not_read` | POII kept the file unchanged but has no text from it, so it can be found by browsing but not by its words, and cannot be quoted. Download the original to read it. |

### Files: why one was not read

API field: `reading.reason` (only with `not_read`; ADR-0025 §1)

| Shown as | Code | Meaning |
| --- | --- | --- |
| Not read: no text in it | `no_text` | The file is made of pictures of pages, such as a scan. POII does not read text from pictures yet. |
| Not read: password-protected or old format | `locked` | The file needs a password, or is in an old Office format (.doc, .xls, .ppt). POII opens neither; a copy without a password, or saved as .docx, .xlsx or .pptx, can be read. |
| Not read: damaged | `damaged` | POII could not read the file: it is damaged, or not the kind of file its name says. |
| Not read: too large to read | `too_large` | The file passed one of the limits on reading a file: its size, its pages, sheets or slides, or the length of its text. |
| Kept, not read | `type_not_read` | POII keeps this kind of file but does not read it yet. |
| Not read: reading was stopped | `stopped` | Reading took too long or too much memory, so POII stopped. The file is kept unchanged. |

### Files: their parts

API field: `kind` of `parts` (`GET /v1/sources/:id/reading`; ADR-0025 §3, §4)

| Shown as | Code | Meaning |
| --- | --- | --- |
| Page | `page` | A page of a PDF, numbered as the file numbers it. |
| Sheet | `sheet` | A sheet of a workbook, by its name. A hidden sheet is read like any other and says it is hidden. |
| Slide | `slide` | A slide of a presentation, numbered as the file numbers it. |
| Slide notes | `notes` | The speaker notes of a slide. |
| Heading | `heading` | A heading of a document. The paragraphs under it are found by it. |

### Files: a part with no text

API field: `state` of `parts` (ADR-0025 §3)

| Shown as | Code | Meaning |
| --- | --- | --- |
| Read | `read` | POII read the text of this page, sheet or slide. |
| No text | `no_text` | This page, sheet or slide holds no text (it may be a picture or blank). POII kept it but did not read it. |

### Files: what was not read

API field: `reading.leftOut` (a count per code; ADR-0025 §1, §8)

| Shown as | Code | Meaning |
| --- | --- | --- |
| Pictures | `pictures` | Text inside pictures is not read. |
| Charts | `charts` | Text inside charts is not read. |
| Files inside it | `embedded_files` | Files kept inside this file are never opened. |
| Macros | `macros` | The file holds macros. POII never runs them. |
| Headers and footers | `headers_footers` | The text of headers and footers is not read. |
| Tracked deletions | `tracked_deletions` | Text marked as deleted with tracked changes is not read. |
| Form fields | `form_fields` | What is typed into a form field is not read. |
| Content linked from outside it | `linked_content` | Pictures, templates or files the file links to are never fetched. |

### Files: where a passage is

API field: `place.kind` (`Locator.place`; ADR-0025 §3)

| Shown as | Code | Meaning |
| --- | --- | --- |
| Page | `page` | A passage of a PDF is found by its page: "page 4", "pages 4 to 5". |
| Sheet and cells | `sheet` | A passage of a workbook is found by its sheet and cells: "sheet Prices, B2:D9". |
| Slide | `slide` | A passage of a presentation is found by its slide: "slide 7", or "slide 7, notes" for its speaker notes. |
| Paragraph | `paragraph` | A passage of a Word document is found by its paragraph and the heading above it: "paragraph 12, under 'Pricing'". |
