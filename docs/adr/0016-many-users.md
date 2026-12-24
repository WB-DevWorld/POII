# ADR-0016 Many users: built for many users, switched on later

Status: proposed (design only) · 2026-11-30 · Applies ADR-0015 §8 and §9, and the owner's answer of 2026-11-30 to the question on many users: adopt "built for many users, switched on later" now, and bring basic sharing into release one. This ADR builds nothing. Each slice below is its own pull request; slices that touch identity, sessions, permissions, tokens, schema or public routes are gated.

## Context

Today one POII install has one workspace and one person who signs in, the owner. The database enforces this with the unique index `auth_user_single_owner` (ADR-0009). Authority is `owner` or `delegated` (ADR-0005). Agent tokens read and propose, never confirm (ADR-0009). Every permission check goes through one code path, `apps/api/src/authorization/authorization.ts`, with the capabilities `read`, `propose`, `confirm`, `delete` and `ai_execute`.

Some foundations already suit many users:
- every domain row carries a workspace id;
- attribution (who said it) is separate from approval (who decided, with what authority);
- approvals name the person who confirmed.

POII will be used by many people, like a SaaS. Features built now must not need rewriting when it is. Folders, labels, chats, connector grants, jobs and share links are about to be built (ADR-0015), so the shape has to be settled first.

## Decision

Rules are marked **required** or **recommended**, as in ADR-0014.

### 1. The rule for all new work (required, from now on)

- **Workspace and creator on every new table.** Every new table carries `workspace_id` and the id of the actor who created the row (`created_by_actor_id` or an equally clear name). A table that holds per-person data (settings, the opening screen, drafts, chat state, tags that are personal) also carries the person's actor id.
- **One authorisation path, with the resource in hand.** Every new check goes through `authorization.ts`. As sharing arrives, the check takes the actor, the action and the resource (its workspace, and later its project). A check never compares an actor to "the owner" directly: it asks for a capability.
- **Always scoped by workspace.** Every query filters by the workspace of the request. No cross-workspace reads, joins, recognition or search.
- **No singletons for things that belong to a person.** Settings, caps, consent, connector grants and opening screens are stored per person and per workspace, even while there is only one person.
- **Say who did it.** Every change to people, roles, invitations, tokens, caps, settings and share links writes an audit event.

### 2. Tenancy

- **Organisation → workspaces → projects.** A workspace is the boundary of isolation: records, sources, search, recognition, quotas and backups are per workspace. Projects are inside a workspace (ADR-0015 §5). Each person can later have a personal workspace.
- **Release one** keeps one implicit organisation and one workspace per install. Organisation administration stays out (ADR-0015 §1).

### 3. People, membership and sign-in

- A person who signs in is a `person` actor in the workspace, linked to a sign-in user through the identity port (local sign-in now, AccessLobby later; ADR-0004).
- A new `workspace_member` table holds the workspace, the person's actor id, the role, who invited them, when they joined and when they were removed. Removal sets the time; it never deletes history.
- `auth_user_single_owner` gives way to "exactly one owner per workspace": a partial unique index on the owner role in `workspace_member`. This changes the identity contract, so its PR is gated.
- **Invitations** are one-time links: random, stored only as a hash, bound to one role, valid for 7 days by default, used once, revocable, and audited when created, used and revoked.
- **Removal takes effect on the next request.** The membership is checked on every request, the person's sessions are ended, and their tokens are revoked.

### 4. Roles

| Role | Can | Cannot | Release one |
| --- | --- | --- | --- |
| Owner | Everything: people, roles, tokens, caps, settings, backup and restore, delete | — | Yes (today's owner) |
| Admin | People, roles, settings, caps within the owner's limits, the audit log | Remove the owner, restore over the workspace | Designed, off |
| Approver | Read; propose; confirm, reject and replace records (authority `delegated`); use AI only if the owner allows it, within the approver's own daily cap (off by default) | Delete; manage people, tokens, caps or settings; back up or restore | Yes (ADR-0015 §9) |
| Contributor | Read; propose | Confirm, reject, delete | Designed, off |
| Viewer | Read | Anything else | Yes (ADR-0015 §9) |
| Guest | Open one shared item through a link | Anything else; no workspace navigation | Yes, as share links (§6) |
| Agent token | Read, or read and propose, as scoped (ADR-0009) | Confirm, reject, delete, manage anything | Yes (today) |

Roles map onto the capabilities in `authorization.ts`. New capabilities are added there when a slice needs them (for example `manage_people`, `manage_settings`, `share`). A role is never widened through a personal setting or UI preference: the owner's Chameleon standard forbids changing permissions through personalisation.

**Recommended later:** "who may confirm here" per project, so an approver can be limited to some projects.

### 5. Working at the same time

- **Edit version N.** Once two people can edit, a candidate edit names the version it changes; the API refuses a stale one with a clear message. Confirmed records already cannot change (ADR-0005).
- **Recommended later:** comments on marks, mentions of people, an activity feed and notifications.

### 6. Sharing by link

- A `share_link` row holds:
  - the workspace, and who created it;
  - what it shows: a conversation with its marks, a decision's story, the current picture, or a context pack;
  - the hash of the link's secret;
  - the expiry (30 days by default), and when it was revoked;
  - whether never-send material is included (off by default; on only when the owner turns it on for that link).
- Every view is logged in its own row: the link, the time, and a coarse client description, never the full address.
- Link pages live on their own public route on the web host. They show only that item, with no workspace navigation. They are hidden from search engines (`X-Robots-Tag: noindex` and a robots meta tag), rate-limited, `no-store`, and under the strict security headers.
- Revoking a link, or letting it expire, stops it on the next request.

### 7. A second wall in the database (recommended, after the first slice)

- PostgreSQL row-level security, table by table. The application sets the workspace of each transaction (for example `SET LOCAL poii.workspace_id`).
- Policies admit only rows of that workspace. The application's database role cannot bypass them; migrations run under a separate role.
- A test proves that a query without the setting returns nothing.

### 8. Quotas and fairness (recommended)

- Storage, AI spend and request rates are counted per person and per workspace, so one heavy user cannot slow the others.
- Background jobs are taken fairly per workspace.
- The daily AI caps of ADR-0015 §11 are the first per-person quota.

### 9. Admin console and operator access (later)

- **Admin console:** one per organisation, for admins.
- **Operator:** whoever runs the service gets support access to a workspace only with that workspace's consent. The access is time-limited, audited and visible to the workspace's owner.

## Slices

1. **Release one, step 4 (gated: identity, schema).** `workspace_member` with the owner, approver and viewer roles; invitations; removal; the single-owner index replaced.
2. **Release one, step 4 (gated: identity, public route).** Share links (§6).
3. **After release one.** Admin and contributor roles; per-project authority; row-level security; per-person quotas; personal workspaces and organisations; the admin console; operator access; collaboration features.

## Consequences

- Work in steps 1 to 3 of ADR-0015 follows §1 now: the arrivals table (#114) already carries the workspace and the actor. Folders, projects, labels, assignments, jobs, uploads, chats and connector grants will too, and the opening-screen setting is stored per person.
- The single-owner assumption stays in place until slice 1, so nothing changes for the owner today.
- Billing, organisation administration and AccessLobby organisation sign-in are not decided here.

## Amendment 1 — team features before launch, each switched off

Status: proposed · 2026-12-23. The owner asked on 2026-12-23 for the team features other products have (team sign-in, an admin console, audit export) to be built before launch ("Start and build everything now before launch"). This brings part of slice 3 forward. Each part is off until an environment switches it on, so nothing changes for release one's journeys, and each ships as its own gated PR. ADR-0027 has the rule for every feature built this way.

### A. The audit log can be read and exported

- `POII_AUDIT_LOG_ENABLED=true` adds `GET /v1/audit` and `GET /v1/audit/export` and the page `/settings/audit`. Off: the routes do not exist.
- New capability `view_audit`, the owner's. Never a token or an assistant.
- It reads the audit events every change already writes; nothing new is recorded except that the log was exported (`audit.exported`). Details can name folders, projects and people, so the file is as private as a backup.
- One index is added (`audit_event_workspace_at_idx`); no row changes. How long events are kept is not decided here: today they are kept for as long as the workspace.

### B. Team admin: the admin role, changing roles, ending sign-ins

- `POII_TEAM_ADMIN_ENABLED=true` adds the page `/settings/team` and its routes (docs/api.md, "Team admin"). Off: the routes do not exist and a stored admin counts as an approver.
- **The admin of §4, narrower.** An admin does what an approver does, and runs the team: people, invitations, roles, the audit log, everyone's jobs and the organising rules. Caps stay the owner's (changing one needs the owner's password), and so do deletion, backup, restore, tokens, share links, connectors and AI.
- **An admin never makes or changes an admin.** That is the owner's alone (`manage_admins`), so admins cannot multiply or lock each other out.
- **Leaving a role takes what came with it.** An approver's AI allowance ends; an admin's unused invitations are withdrawn, also when the admin is removed.
- One value is added to `member_role`. PostgreSQL cannot take a value out of an enum again, so going back is: switch the setting off (admins count as approvers at once) or set the last admins to another role. The unused value does no harm, and an older API image gives a stored admin no access at all.
- Not built: groups, per-project authority, organisation-wide policies and several workspaces.

### C. Team sign-in: invited people use AccessLobby

- `POII_TEAM_SIGNIN_ENABLED=true` lets an invited person join with their AccessLobby account, or connect it later, and sign in with it. It needs AccessLobby sign-in to be set up. Off: AccessLobby stays the owner's alone and nothing changes.
- **This is the later decision ADR-0012 Amendment 1 left open** ("Members linking, and Join"). Its default 3 stands: members come after the owner's own AccessLobby test has passed, which is why this is switched on by hand and not with AccessLobby.
- **An invitation is still the only way in.** AccessLobby proves who someone is; the invitation decides that they may be here and as what. An AccessLobby account without an invitation or a link gets nothing. Accounts are never matched by email, and the address is not read or kept.
- **Joining asks for a fresh AccessLobby sign-in**, so a link opened in a shared browser never joins whoever was signed in there.
- **A person who joined this way has no POII password.** They cannot unlink AccessLobby, and while AccessLobby is down they cannot sign in. The owner's password is unaffected. Switching team sign-in off shuts these people out until it is on again; the Team admin page shows who has no password.
- **Back-channel logout is narrowed**, as ADR-0012 said it would be: only the sessions from the AccessLobby sign-in that ended. This holds for the owner too while the setting is on.
- No migration. AccessLobby must admit each person to POII (its client `poii-staging` admits only people who were granted entry).
- Not built: requiring AccessLobby (no passwords at all), creating accounts from a directory (SCIM), and other identity providers.
