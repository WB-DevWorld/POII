# Product experience and quality

Written 2026-12-21 against `main` `29568b0`. ADR-0015 and ADR-0023 §12 say the owner's UI/UX standard ("Chameleon") applies to every screen. This folder says how POII shows that it does. It adds no new rule to the ADRs and changes no budget, label, code or gate. Where an ADR and this folder disagree, the ADR wins and this folder is corrected.

## The rule in one sentence

A change is not finished because it works. It is finished when a person can understand their choices, complete the task, see what is true now and recover when something goes wrong, and the PR shows the evidence for that in proportion to what a failure would cost.

Removing something, or making a step simpler, can be the best change.

## Three practices, and where each lives in POII

| Practice | What it is | Where it lives |
| --- | --- | --- |
| **One design reference** | How POII looks and behaves: device classes, colours, type, parts, list and page rules, states, labels. | ADR-0023 §2 to §6 (look and structure), ADR-0014 (labels and codes), `apps/web/src/app/globals.css` (tokens), `apps/web/src/lib/labels.ts` (one label per code). Nothing is copied here, so there is one source. |
| **One experience audit** | A living list of what is wrong or not yet shown in the experience: stable ids, severity, evidence, owner, the next check. | [`experience-audit.md`](experience-audit.md). |
| **One quality gate** | The questions a PR answers before it counts as done, each with an explicit result. | The "Quality gate" section of `.github/pull_request_template.md`, explained below. |

Per-page speed, size and API-call budgets are in [`page-budgets.md`](page-budgets.md).

## Results a check can have

Every check in a PR's quality gate, and every line of the audit, has exactly one of these:

| Result | What it means | What may be claimed |
| --- | --- | --- |
| **Verified** | The check ran on a named commit, in a named place (local, CI, staging), with a result. | Only what that check covers, at that commit, in that place. |
| **Failed** | The check ran and did not meet its expectation. | Nothing. Open or link an audit line and keep the failing example. |
| **Unknown** | Not run, blocked, partial, stale, or run on another commit. | Nothing. Say what the next check is. |
| **Not applicable** | The change cannot affect it, with the reason in a few words. | That the change is out of its scope. |

A ticked box is not a result. A check that was skipped is unknown, never verified. A green CI run verifies what CI runs, not a staging or production claim (AGENTS.md).

## Severity

| Severity | Meaning |
| --- | --- |
| **S1** | Blocks the change: a false success, a privacy or authorization failure, lost data, a critical accessibility blocker, or a broken recovery. |
| **S2** | Fixed before release one is accepted, unless the owner records an exception with a reason, a mitigation and a date to look again. |
| **S3** | A tracked minor problem. |
| **S4** | A refinement. |

No score, deadline or polish outweighs an S1. An exception is not a pass.

## The ten questions

The PR template asks these. Each question names the parts of the experience it covers. Answer the ones the change can affect; mark the rest not applicable with a reason. A wording fix needs a small review; a change to what a person is told about a decision, a source, AI spending or sharing needs a full one.

| Id | Question | Look at |
| --- | --- | --- |
| Q01 Need | Who is this for, what task does it serve, and could something be removed instead? | The person's own words for the task; a simpler alternative. |
| Q02 Fit | Does it follow the design reference? | ADR-0023 §3 to §6: the words first, tags in words, one main action, no code leading a row. |
| Q03 Journey | Can a person start, finish, leave and come back? | The link in, the way back, Recent and "Where you stopped", a refused or expired link. |
| Q04 States | Can a person tell what is true right now? | Empty, slow, interrupted, partial, offline, refused, candidate versus confirmed, replaced. Never show an unconfirmed outcome as done. |
| Q05 Correctness | Does the effect happen once, inside the workspace and the person's authority? | A retry, a changed permission, two tabs, the record read back through the API. |
| Q06 Inclusion | Can the supported people complete the whole task? | Keyboard, zoom and text size, screen reader where the page changed, plain language. |
| Q07 Adaptation | What changes with the device, the theme, the network or the role, and what stays the same? | Phone, tablet and desktop classes; without JavaScript; offline; a role with less authority. |
| Q08 Performance | Is it within its budgets? | [`page-budgets.md`](page-budgets.md): JavaScript, HTML, page speed, API calls per page and response size. |
| Q09 Trust | Who can see, send, spend, correct or undo it? | Never-send inherited everywhere, AI output a candidate until a person confirms, sharing scope, what leaves the server. |
| Q10 Evidence | What was run, where, and what would reopen it? | Exact SHA, what ran and what did not, the audit lines it opens or closes. |

## Keeping it current

- A PR that finds a problem it does not fix adds a line to the audit.
- A PR that fixes one moves the line to "Fixed, recheck" with its SHA; a later check against the original symptom moves it to "Closed".
- Lines are never deleted or renumbered. A line that turns out wrong is marked so, with the reason.
- The audit is read again before release one is accepted and at each release after it.
