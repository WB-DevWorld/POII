# Retrospective

An honest look at the work from 2026-10-09 to 2026-12-23, area by area. "Went well" and "fell short" state facts from the [history](PROJECT_HISTORY.md). **The verdict is our conclusion.** Changes are described once, in [What we would do differently](WHAT_WE_WOULD_DO_DIFFERENTLY.md).

## In short

- **The product is strong where it was designed first:** the record model, sources and evidence, "never send to AI", spending caps, backups.
- **It was slowed by what came last:** production, real services, a view of the whole journey, page speed.
- **The release rules are the best and the most expensive part.** They stopped unapproved sensitive changes. Together with a 40-minute CI they also set a pace of about one merge an hour.
- **Care in recording was high, care in finishing was lower.** On 23 December there were 30 open pull requests and no production.

## Area by area

### Architecture and planning

- **Went well.** Ports for identity, AI and storage. Workspace and author on every table from the start, so inviting people needed no rewrite. Decisions were written before code.
- **Fell short.** Scope grew twice in a week and once more three days before launch. Production was planned last.
- **Verdict.** Good architecture, weak sequence. [D-01](WHAT_WE_WOULD_DO_DIFFERENTLY.md#d-01), [D-03](WHAT_WE_WOULD_DO_DIFFERENTLY.md#d-03)

### Code organisation

- **Went well.** Clear separation of API, web, contracts and MCP tools. The contract is shared and typed.
- **Fell short.** A few very large files, and shared files that many branches append to.
- **Verdict.** Sound at the level of packages, and less so inside the largest pages. [D-13](WHAT_WE_WOULD_DO_DIFFERENTLY.md#d-13)

### Development workflow

- **Went well.** Small pull requests, squash merges, automatic staging, image digests.
- **Fell short.** One long CI job, merges in single file, approvals lost through late pushes.
- **Verdict.** Safe and slow. [D-04](WHAT_WE_WOULD_DO_DIFFERENTLY.md#d-04), [D-05](WHAT_WE_WOULD_DO_DIFFERENTLY.md#d-05)

### Technology and libraries

- **Went well.** PostgreSQL for data, search and jobs kept the number of services low. Drizzle with SQL migrations, and Better Auth, have held up.
- **Fell short.** Sign-in was first written in-house. Snapshots drifted from the migrations unseen for about six weeks.
- **Verdict.** We would choose the same set again. [D-15](WHAT_WE_WOULD_DO_DIFFERENTLY.md#d-15)

### Component design

- **Went well.** Pages work without JavaScript, layouts are checked at 15 sizes, colours come from tokens in two themes.
- **Fell short.** The shared design came after the pages, so most pages were styled twice.
- **Verdict.** Good now, and it cost two rounds. [D-02](WHAT_WE_WOULD_DO_DIFFERENTLY.md#d-02), [D-14](WHAT_WE_WOULD_DO_DIFFERENTLY.md#d-14)

### Database and data management

- **Went well.** Migrations only add and are tested from empty and from the previous release. Restore was timed at full size.
- **Fell short.** The first import dropped a "never send" choice. Staging ran for 18 days before its first backup.
- **Verdict.** Among the strongest areas. What deletion leaves behind is still undecided. [KI-12](KNOWN_ISSUES_AND_TECHNICAL_DEBT.md#ki-12)

### API and integrations

- **Went well.** A written contract, one shape for errors, keys that make retries safe.
- **Fell short.** General endpoints led to a call per row. Integrations were tested against mocks for too long.
- **Verdict.** Solid API whose use by the pages had to be corrected. [D-10](WHAT_WE_WOULD_DO_DIFFERENTLY.md#d-10), [D-12](WHAT_WE_WOULD_DO_DIFFERENTLY.md#d-12)

### Security and performance

- **Went well.** Secret scanning of the whole history, image scanning by digest, a bot with narrow access, strict security headers, encrypted backups whose private key is not on the server.
- **Fell short.** The approval rule was not enforced for the first gated merge. Page calls had no limit until December. Nothing behind sign-in has been timed on staging.
- **Verdict.** Security is ahead of performance. [D-06](WHAT_WE_WOULD_DO_DIFFERENTLY.md#d-06), [D-11](WHAT_WE_WOULD_DO_DIFFERENTLY.md#d-11)

### Testing, debugging and quality

- **Went well.** Tests run against a real database and a real browser. Acceptance claims are mapped to tests. CI caught real faults.
- **Fell short.** Shared test data caused false alarms. No person has done the screen-reader pass or the first-use test. An audit found a double save that the suite had missed.
- **Verdict.** Very good at what machines can check. The human checks are missing. [D-16](WHAT_WE_WOULD_DO_DIFFERENTLY.md#d-16), [D-17](WHAT_WE_WOULD_DO_DIFFERENTLY.md#d-17)

### Operations

- **Went well.** Monitoring rules are tested in CI, and every deploy is recorded.
- **Fell short.** Staging's API was down for about four days in the last fortnight before launch.
- **Verdict.** Well instrumented, without a clear owner when something breaks. [D-08](WHAT_WE_WOULD_DO_DIFFERENTLY.md#d-08), [D-09](WHAT_WE_WOULD_DO_DIFFERENTLY.md#d-09)

### Documentation and communication

- **Went well.** Every claim says what was run and what was not. Corrections are written where the error was.
- **Fell short.** The ledger and the status page are too long to read, and some statuses are out of date.
- **Verdict.** Honest and complete, and hard to use. [D-18](WHAT_WE_WOULD_DO_DIFFERENTLY.md#d-18)

### Priorities and time

- **Went well.** The core came first. Long stretches of work ran without needing the owner.
- **Fell short.** Two gaps without a merge, 41 days and 5 days. The second came from a message that was not delivered. We do not know the reason for the first.
- **Verdict.** Speed in bursts, with waits between them that cost more than the building. [D-04](WHAT_WE_WOULD_DO_DIFFERENTLY.md#d-04)

### Collaboration and coordination

- **Went well.** Once lanes and one merging thread were agreed, many threads worked in parallel with few collisions. Reading other teams' status files prevented a deploy in the middle of another team's change.
- **Fell short.** Work was built twice, handed to a computer that could not do it, and reported as waiting when it was done.
- **Verdict.** Good after each lesson, and most lessons were learned by accident. [D-07](WHAT_WE_WOULD_DO_DIFFERENTLY.md#d-07), [D-19](WHAT_WE_WOULD_DO_DIFFERENTLY.md#d-19), [D-20](WHAT_WE_WOULD_DO_DIFFERENTLY.md#d-20)

## What this review cannot judge

Whether the product is useful to someone who did not build it. No such person has been watched using it.
