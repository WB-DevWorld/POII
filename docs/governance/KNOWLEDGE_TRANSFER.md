# Knowledge transfer

For whoever takes POII over, and for teams that want to use what it learned.

## Taking POII over

### What you must receive from the present owner

None of this is in the repository, and POII cannot be run without it.

- [ ] Admin access to the GitHub organisation, and the bot's app and private key
- [ ] The server, the deploy tool, DNS, and the registry credential
- [ ] The settings of each environment, and where the secrets are kept
- [ ] **The private backup key.** Open one real backup with it before you accept the handover
- [ ] The backup bucket, uptime service, monitoring server and error tracker
- [ ] The accounts at the AI providers, with their spending limits
- [ ] The agreement with AccessLobby about POII's registration
- [ ] The private decision notes that the decision records refer to
- [ ] The private record of open security points
- [ ] Your GitHub name in `CODEOWNERS` and in `approvers` of [risk-classes.json](../../.github/release-policy/risk-classes.json). Only the present owner can approve that change

### Your first week

| Day | Do | You know it worked when |
| --- | --- | --- |
| 1 | Read the [overview](../project/OVERVIEW.md), [glossary](../glossary.md) and [architecture](../architecture/ARCHITECTURE.md). Run POII locally | You marked and confirmed a decision |
| 2 | Read [BUILD-BASELINE](../../BUILD-BASELINE.md), [decisions](DECISIONS.md) and the [release policy](../release-policy.md) | You can say why a token can never confirm |
| 3 | Read the [operations guide](../operations/OPERATIONS.md). Find each health answer, log and alert | You found the last backup's time |
| 4 | Restore a backup into an empty local install ([drill](../runbooks/backup-and-restore-drill.md)) | The counts match |
| 5 | Make a small documentation fix and follow it to staging | `/health/ready` shows your commit |

Then read the [known issues](../lessons/KNOWN_ISSUES_AND_TECHNICAL_DEBT.md) and [risks](RISKS.md), and settle the open decisions.

### What you should know beforehand

TypeScript, SQL and PostgreSQL, React with server rendering, HTTP and sessions, Docker, GitHub Actions. OAuth and MCP only for sign-in and the connector.

### Things that surprise people

- Every merge to `main` deploys, even a corrected spelling.
- Settings that the deploy file does not name are silently ignored.
- An approval disappears when something is pushed after it.
- The page has its own server. The browser never talks to the API.
- "Proposed" in a decision record does not mean "not built" ([list](DECISIONS.md)).
- Most code was written by AI agents under the owner's direction. The reasons are in pull requests and decision records, not in anyone's memory.

## For other teams

### Patterns to copy

These do not depend on POII. Each has been used here.

| Pattern | What it solves | See |
| --- | --- | --- |
| **Keep "said" apart from "approved"** | Proposals that pass for decisions | [ADR-0005](../adr/0005-record-model-attribution-approval-and-time.md) |
| **AI proposes, a person confirms** | Trust in what a model wrote | [ADR-0007](../adr/0007-ai-execution-port-disclosure-and-caps.md) |
| **Preview, bind, send** | Nobody knows what went to the provider | [ADR-0007](../adr/0007-ai-execution-port-disclosure-and-caps.md), `apps/api/src/ai` |
| **Caps before the call**, with a reservation | Bills | the same |
| **Risk by path**, checked from the base branch, with a test that sensitive files are covered | Agents that change too much | [release policy](../release-policy.md), `.github/release-policy` |
| **Agents have their own identity** | The owner approving the owner's own work | [setup](../runbooks/owner-setup.md) |
| **A port with an `off` state** | Being tied to one supplier | `apps/api/src/ports` |
| **Jobs in PostgreSQL** | A queue service for a small product | [ADR-0017](../adr/0017-background-jobs-and-resumable-uploads.md) |
| **Deploy the digest that was tested**, write down each deploy | "What is running?" | [ADR-0010](../adr/0010-staging-deploy-mechanics.md) |
| **Backups the server can write but not read** | A stolen server also giving away its backups | [backup-format](../backup-format.md) |
| **Reading unknown files in a locked-down process** | Harmful PDF and office files | [ADR-0025](../adr/0025-files-that-are-not-text.md) |
| **One combined answer for a page, with a budget** | Slow pages from many calls | [page budgets](../quality/page-budgets.md) |
| **A health page that names the refused setting** | Days of guessing | [L-18](../lessons/LESSONS_LEARNED.md#l-18) |
| **Tests that keep documents and code in step** | Documentation that rots | [maintenance](../../DOCUMENTATION_MAINTENANCE.md#what-is-checked-by-a-machine) |

### Mistakes to avoid

| Do not | Because | Lesson |
| --- | --- | --- |
| Leave production until the end | It becomes the largest unknown at the worst time | [L-56](../lessons/LESSONS_LEARNED.md#l-56) |
| Let an optional feature stop the start | Staging was down for four days | [L-17](../lessons/LESSONS_LEARNED.md#l-17) |
| Trust more than fifty tests against a mock | The real service found two faults in a day | [L-37](../lessons/LESSONS_LEARNED.md#l-37) |
| Start nine features at once | The queue moves to merging | [L-55](../lessons/LESSONS_LEARNED.md#l-55) |
| Build screens before a prototype | Most were drawn twice | [L-40](../lessons/LESSONS_LEARNED.md#l-40) |
| Fetch once for each row | About 150 calls for one search | [L-29](../lessons/LESSONS_LEARNED.md#l-29) |
| Rely on a written rule | It was broken in good faith on the first try | [L-01](../lessons/LESSONS_LEARNED.md#l-01) |

### Standards and tools

| We would recommend to most teams | Only because of POII's situation |
| --- | --- |
| Short decision records | Agents as the main authors |
| Images by digest, base images included | Dokploy on a shared server |
| Secret, dependency and image scans from the first day | One monolith and one database |
| Restore drills in CI and one at full size | Everything must also work without JavaScript |
| WCAG 2.2 AA checks on every page, plus a real person | Works with every other product switched off |
| Budgets for calls and kilobytes | A public repository, so private reasons live elsewhere |
| Contracts shared between server and client | Two AI providers behind one port |
| Adding before removing in migrations | An own migration runner |

**Before you copy the agent workflow, have:** a protected main branch, a separate bot identity, tests you trust, someone who answers approvals within hours, and a way back from a bad deploy.

The order for a new project is in [RECOMMENDATIONS.md](../lessons/RECOMMENDATIONS.md#for-any-new-project). All 57 lessons: [LESSONS_LEARNED.md](../lessons/LESSONS_LEARNED.md).
