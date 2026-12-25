# Security and privacy

What POII protects, how, and what is still open. **VERIFIED** in the code of `main` `a5994aa` on 2026-12-24 unless marked. This is a description, not an audit, and no outside party has tested POII.

## What matters most

1. The owner's sources and decisions. They can hold anything a person has said to an AI.
2. That a "confirmed" decision really was confirmed by that person.
3. The keys: AI providers, backups, sessions.

## Who can do what

One file decides: `apps/api/src/authorization/authorization.ts`. The role is read again on every request and before every job.

| | Read | Propose | Confirm | Use AI | Delete, share, manage, back up |
| --- | --- | --- | --- | --- | --- |
| Owner | Yes | Yes | Yes | Yes | Yes |
| Approver | Yes | Yes | Yes | Only with the owner's allowance | No |
| Viewer | Yes | No | No | No | No |
| Token or assistant | By its scope | By its scope | **Never** | No | No |
| Share link | One item | No | No | No | No |

Changing an AI cap also asks for the password again.

## Ways in

| Way | Protection |
| --- | --- |
| Password | Better Auth; at least 12 characters; attempts limited; a session ends after 14 days at the latest |
| AccessLobby | OpenID Connect with PKCE. An account is linked only by someone signed in to both. Never matched by email |
| Invitation | One use, 7 days |
| Owner token | At most 366 days. Shown once, stored as a SHA-256 hash |
| Share link | 30 days by default, stored as a hash, views logged, hidden from search engines |
| Connector | OAuth 2.1; short access tokens; each call logged; the person must allow it |

Withdrawing any of them works on the next request.

One page needs no way in: `/about` says what POII is. It asks the API nothing and shows nothing of this POII. Search engines are told to leave out every page; [a setting](../engineering/CONFIGURATION.md#the-public-page) can let them list `/about`, and only that. What `/about` says about who can see data follows this document.

## Never send to AI

A source or a chat can be marked. A project can mark everything filed in it. The mark:

- covers every record that quotes the source;
- is checked when a request is prepared and again when it is sent;
- holds for the connector, tokens, packs for AI, share links and offline copies;
- wins over any looser setting, also when the same text arrives twice;
- can be loosened only by a person with that right, on purpose.

It governs AI, not the network. A proxy such as Cloudflare, if switched on, sees traffic in transit.

## What leaves the server

| To | What | When |
| --- | --- | --- |
| Anthropic or OpenAI | Exactly the previewed text | AI is on, and a person consented |
| A connected assistant | Allowed records and passages | The owner connected it |
| AccessLobby | A sign-in request | A person uses it |
| Backup bucket | An encrypted file | Nightly |
| Error tracker | A fixed list of fields. No text, titles or request bodies | It is set up |
| Metrics reader | Counts | It has the token |

No analytics and no telemetry. Fonts are served by POII itself.

## Technical protection

| Area | What is there |
| --- | --- |
| Pages | Content Security Policy with a new nonce for each answer, HSTS, no framing. CI fails below grade A+ |
| Requests from other sites | Refused before they reach the application |
| Imported text | Shown as plain text: no HTML, no remote images. It is data and never an instruction |
| Files that are not text | Read in a separate locked-down process, when formats are added |
| Input | Checked against a schema. SQL through Drizzle with parameters |
| Containers | A normal user, limits, a private network, images by digest |
| Supply chain | Exact versions, audits, image scans, CodeQL, dependency review |
| Secrets | Push protection, a scan of the whole history, scans of images and reports |
| Changes | Sensitive paths need the owner's review; the rules cannot be bypassed |
| AI spending | Daily and monthly caps checked before each call |

## Privacy

| Question | Answer |
| --- | --- |
| Personal data held | Names of members, sign-in data, and whatever people import, which may concern others |
| How long | Sources until deleted. AI replies 90 days. Backups 30 runs. Audit log: no limit |
| Deleting | Content and search entries go at once. Copies in earlier packs, stored answers and backups remain ([KI-12](../lessons/KNOWN_ISSUES_AND_TECHNICAL_DEBT.md#ki-12)) |
| Taking it along | Packs and a full backup in a documented format |
| Legal basis, privacy notice, agreements with providers, record of processing | **UNKNOWN.** Nothing in the repository. The owner should settle these before other people's data is processed in earnest |

## Open points

POII is not free of weaknesses. Points that are not fixed yet and could help an attacker are kept in a private record that the owner holds, and are described here once they are closed. A new team gets that record at the [handover](../governance/KNOWLEDGE_TRANSFER.md).

| Point | See |
| --- | --- |
| No private way to report a weakness | [SECURITY.md](../../SECURITY.md) |
| No outside security test | [Standards](../governance/STANDARDS.md) |
| Several hardening points, held privately | Above |
| What deletion leaves behind | [KI-12](../lessons/KNOWN_ISSUES_AND_TECHNICAL_DEBT.md#ki-12) |

When something happens: [incident steps](../operations/OPERATIONS.md#when-something-breaks), [leaked secret](../operations/OPERATIONS.md#a-secret-has-leaked).
