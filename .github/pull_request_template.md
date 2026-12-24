## Scope

Issue disposition: `Closes #N` / `Relates to #N` (remaining gate: …) / `No issue` (reason: …)

## Risk class

Routine or gated (see `docs/release-policy.md`). If gated: which class, and the owner's approval phrase or "awaiting approval".

## Evidence

Exact SHA. What was run locally (typecheck, tests, build, smoke) and what was not. Mocked parts labelled mocked.

## Data and policy impact

Migrations (expand/contract), permissions, information policy, secrets, rollback.

## Documentation

Which documents this change made untrue, and that they are corrected here (`DOCUMENTATION_MAINTENANCE.md`), or `None` and why. A lesson worth keeping: its number, or `None`.

## Quality gate

See `docs/quality/README.md`. Give each question one result: **verified** (what ran, at which SHA, where), **failed** (and the audit line), **unknown** (and the next check) or **n/a** (and why). A ticked box is not a result.

- Q01 Need:
- Q02 Fit (design reference, ADR-0023 §3 to §6):
- Q03 Journey (start, finish, leave, come back):
- Q04 States (what is true now; nothing unconfirmed shown as done):
- Q05 Correctness (once, in the workspace, within authority):
- Q06 Inclusion (keyboard, text size, screen reader where a page changed):
- Q07 Adaptation (phone, tablet, desktop; without JavaScript; offline; a role with less authority):
- Q08 Performance (`docs/quality/page-budgets.md`; API calls and response size for an API or page change):
- Q09 Trust (never-send, candidates, sharing, what leaves the server):
- Q10 Evidence (audit lines opened or closed):
