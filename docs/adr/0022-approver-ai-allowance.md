# ADR-0022 The approver's own AI allowance, off by default

Status: proposed (design only) · 2026-12-04 · Designs the slice ADR-0019 §4 left open: "the owner's per-person AI allowance … its own gated slice (identity, AI spend)". Applies ADR-0016 §4 (an approver may "use AI only if the owner allows it, within the approver's own daily cap (off by default)") and §8 (daily caps are the first per-person quota), and ADR-0018 §3 (the top tier). Gated: identity and permissions, AI spend, data model. Nothing is built here; a later PR builds it. Points marked **default, owner to confirm** are built as written unless the owner changes them.

## Context

- **Who may spend today.** `ai_execute` belongs to the owner's role only (`apps/api/src/authorization/authorization.ts`). An approver may preview ("Ask every time" up to the text), never send. Agent tokens and connector assistants never send.
- **Caps today** are per provider per workspace: a daily and a monthly cap (`ai_cap`, `apps/api/src/ai/caps.ts`), changed only by the owner (`manage_caps`) with the password entered again (#177). Every send reserves its upper estimate against both under the provider's lock.
- **Consents** (ADR-0019, built in #197) are a person's own; an approver's column in ADR-0019 §4 waits for this allowance: "Ask once" for themself, small and mid tiers, top only if the owner allows it; never a standing approval; sends only within their own daily cap; can still withdraw their own approvals after the allowance is taken away.
- **People and roles** live in the people module (ADR-0016 slice 1): `workspace_member`, read on every request by `common/membership.ts`, so a change takes effect on the next request. The owner manages people on `/settings/people` and the caps on `/settings/ai`.
- **The ledger** `ai_usage` already names the person who sent each call (`actor_id`), so a person's own day can be counted without a new ledger column.

## Decision

### 1. Where it lives: two small tables in the people area

| Table | One row per | Holds |
| --- | --- | --- |
| `member_ai_allowance` | workspace and person | `allowed` (the switch, false by default), `top_tier_allowed` (false by default), `allowed_at` (when it was last turned on), who created and last changed it, and when |
| `member_ai_cap` | workspace, person and provider | `daily_cap_micro_usd` (0 or more), who created and last changed it, and when |

- **Not a column on `workspace_member`.** A membership says who someone is in the workspace; the allowance says how much they may spend. Per-provider caps do not fit in columns, and the next per-person quotas (ADR-0016 §8) belong next to these, not in the membership.
- **Changed in place, like `ai_cap`;** every change is in the audit log with the values before and after (§6). Rows are never deleted: taking the allowance away sets `allowed` to false and keeps the caps, so the form shows them if the owner turns it on again.
- **No row means off,** and a provider without a cap row has a cap of 0 (nothing can be sent to it).
- **Both carry `workspace_id` and the person's actor id** (ADR-0016 §1), and cascade with the workspace and its actors, as `ai_cap` does.
- **Not in backups** (**default, owner to confirm**), like `ai_cap`, `ai_consent` and `workspace_member`: a restore never gives anyone permission to spend. `apps/api/src/modules/backup/registry.ts` lists both as left out.
- A person removed and invited again is a new person actor, so they start with none (ADR-0016 §3).
- The migration is `apps/api/drizzle/0022_approver_ai.sql`: 0019 is the result cache (#202), 0020 organising suggestions (ADR-0021) and 0021 the Ask POII data model (ADR-0020). Expand only.

### 2. Who sets it

- **The owner, with both capabilities that cover it:** `manage_people` (it widens what a person may do) and `manage_caps` (it lets them spend). Today both are the owner's alone; if an admin role ever holds them, it gets this too.
- **Only for an approver** in an active membership. The owner's AI comes from the role, and a viewer never gets one: the owner, a viewer and a removed person are `409 ai_allowance_approvers_only`; an unknown person is `404`.
- **The password, entered again, to turn it on or change it** (**default, owner to confirm**). Why: it lets another person spend every day without asking the owner, so an open session is not enough. The same check, attempt limit and refusals as a cap change and a standing approval, counted together (3 wrong ones in 10 seconds per person and per address, then `429 rate_limited`). Under `local-owner` there is no password: `409 ai_allowance_needs_local_signin`.
- **Taking it away needs no password**, as withdrawing a consent needs none.

### 3. Per-person daily caps, and how they combine with the workspace's

- **One daily cap per provider** for each approver, in USD, whole cents, from 0 to USD 100 (the bound of a workspace daily cap, `AI_CAP_MAX_USD.daily`). 0 means "not with this provider". The form fills in USD 1.00 for each provider the first time (**default, owner to confirm**).
- **What counts:** the person's own `ai_usage` rows for that provider whose reservation falls on the UTC day, settled at their cost and in progress at their reserved estimate: the same rule as the workspace's daily cap, filtered by `actor_id`.
- **No per-person monthly cap** in this slice: the workspace's monthly cap covers everyone's month (ADR-0016 §8 names daily caps as the first per-person quota).
- **Both apply; the first reached stops.** In one reservation, under the provider's lock, POII checks in this order: the workspace's monthly cap, the workspace's daily cap, the person's daily cap, then a consent's ceiling (ADR-0019 §7).
  - Each refusal is `409 cap_reached`, nothing is sent, and `details.scope` says whose cap it was: `workspace` (as today) or `person` (with the person's figures and `resetsAt`).
  - When several would stop a request, the answer names the first in that order: the workspace's caps concern everyone, and a ceiling is named last, as ADR-0019 §7 says.
  - The owner has no per-person cap: an approver at their own cap does not stop the owner.
- A person's cap may be higher than the workspace's daily cap; the workspace's still applies. The form says so.

### 4. The top tier

- **Off unless the owner allows it,** with one switch per approver for both providers (**default, owner to confirm**; ADR-0018 §3). OpenAI's top model costs twice Anthropic's, so a later change may make it per provider (a column on `member_ai_cap`).
- **A new capability `ai_top_tier`** ("choose the top tier"), so that the check stays in `authorization.ts` and `GET /v1/me` tells the web whether to offer it. The owner's role holds it, as it holds every capability. It replaces `ai_execute` wherever the top tier is checked today: a preview at `top`, a consent naming `top`, and now a run at `top`.

### 5. How `authorization.ts` grants it

- `AuthorizableActor` gains `aiAllowance: { topTier: boolean } | null`, like `role` and `connector`: set only by `common/membership.ts` from `member_ai_allowance` on every request (and before every job), and only for a person whose active role is `approver` and whose allowance is on. It is never read from the actor row or from anything a request sends.
- `can(actor, 'ai_execute')` is true for the owner's role, as before, and for an approver with `aiAllowance` set. `can(actor, 'ai_top_tier')` is true for the owner's role and for an approver whose `aiAllowance.topTier` is true.
- Nothing else changes: a viewer, an agent token, a connector assistant, a revoked actor or a person without a membership never holds either, whatever a row says. No other capability is widened, and a role is never widened through a personal setting (ADR-0016 §4): the allowance is the owner's act on another person, never the person's own.

### 6. What happens to a request on its way when the allowance is taken away

The same as a withdrawal of a consent (ADR-0019 §4): the next request stops.

- **At the start of every request** the membership and the allowance are read again, so a request that begins after the owner took it away is `403 role_not_allowed` (`capability: ai_execute`) and nothing is sent.
- **Under the provider's lock.** Changing or taking away an allowance takes the lock of every provider (in a fixed order). Every send reads the person's role and allowance again under its provider's lock, in the transaction that reserves its cost (`caps.ts`), before the caps:
  - taken away before that point: `403 role_not_allowed` (`ai_execute`), nothing reserved, nothing sent;
  - the top tier switched off before that point, for a request at `top`: `403 role_not_allowed` (`ai_top_tier`);
  - a call already reserved finishes, is settled and is counted: a request on its way cannot be called back.
- **The approver's consents stay** when the allowance is taken away, so they can see and withdraw them (`DELETE /v1/ai/consents/:id` needs no AI capability). Nothing is sent under them while it is off.
- **A new allowance starts with no approvals** (**default, owner to confirm**). When the owner turns an allowance on again, every consent of that approver still in force ends in the same transaction as `withdrawn`, ended by the owner: approvals given under an earlier allowance do not come back with a new one, as they do not come back with a new membership (ADR-0019 §4). Changing the caps or the top tier of an allowance that stays on ends nothing.
- **A stored result** (ADR-0018 §6, #202) is sent nowhere and costs nothing, so no cap applies to it. Like a send it needs `ai_execute` (and `ai_top_tier` at `top`), and only those who hold it are offered one. The role and allowance are read again in the reuse's own transaction, as the consent is (`apps/api/src/ai/execution.ts`), so taking the allowance away stops a reuse on its way too.
- **Removing the person** ends everything at once, as today (ADR-0016 §3).

### 7. The approver's column of ADR-0019 §4, built

| | Approver with the allowance |
| --- | --- |
| Ask every time (preview, then execute) | yes; `top` only with the top tier allowed |
| Ask once, for themself | yes: small and mid; top only with the top tier allowed |
| Standing approval | never: it needs `manage_caps`, which no approver holds |
| Send under their own consent | yes, within their own daily cap and the workspace's caps |
| Withdraw their own consent | yes, also while the allowance is off |
| Withdraw anyone else's | no |

### 8. Audit events

Never a password, prompt text or answer text.

- `member.ai_allowance_set`: the person, and the values before and after (`allowed`, `topTierAllowed`, `dailyCapUsd` per provider), and how many of their consents ended (§6).
- `member.ai_allowance_removed`: the person and the values before.
- `member.ai_allowance_refused`: a wrong password (`reason: wrong_password`).
- `ai.consent_ended` (`reason: withdrawn`, `endedBy: person`, `cause: ai_allowance_set`) for each consent a new allowance ends.
- Sends by an approver are the events of ADR-0007 and ADR-0019 (`ai.previewed`, `ai.executed`, `ai.run_refused`, `ai.consent_granted` …), each with the approver as the actor. `ai.cap_reached` gains `scope` (`workspace` or `person`).
- A `403` refusal is not audited, as no capability refusal is; the change that caused it is.

### 9. Contract, screens and labels

**Endpoints** (`packages/contracts/src/api.ts`, `docs/api.md`):

| Method | Path | Capability | Does |
| --- | --- | --- | --- |
| GET | `/v1/people` | `manage_people` | Each member gains `aiAllowance` (an `AiAllowanceView` for an active approver; null for the owner, viewers and anyone removed): `state` (`on`, `off`), `topTierAllowed`, `allowedAt`, `changedAt`, `changedByActorId`, and per provider `dailyCapUsd` with today's `spentUsd`, `reservedUsd`, `remainingUsd` and `calls`. |
| PUT | `/v1/people/:actorId/ai-allowance` | `manage_people` and `manage_caps`, with `currentPassword` | `AiAllowanceSetRequest` `{ dailyCapUsd: { anthropic, openai }, topTierAllowed, currentPassword }` → `AiAllowanceView`. Turns it on, or changes it. Never stored for Idempotency-Key replay. Answers with AI off too. |
| DELETE | `/v1/people/:actorId/ai-allowance` | `manage_people` and `manage_caps` | 204. Takes it away; no password. Answers with AI off too. |
| GET | `/v1/ai/allowance` | `read` | The caller's own: `MyAiAllowanceResponse` `{ allowance }`, an `AiAllowanceView` (which carries the UTC `day` and `dayResetsAt`), null for anyone whose AI does not come from an allowance (the owner, a viewer, a token). Answers with AI off too. |

- **Changed:** `Capability` gains `ai_top_tier`; `cap_reached` details gain `scope`. New codes: `ai_allowance_approvers_only`, `ai_allowance_needs_local_signin` (409).
- **Constants** next to `AI_CAP_MAX_USD`: `AI_ALLOWANCE_DEFAULT_DAILY_CAP_USD` (1).

**Screens** (each works without JavaScript):

- **People** (`/settings/people`, the owner): each approver's row shows the allowance in one line ("No AI", or "AI allowed" with each provider's daily limit and what is left today, and whether Most capable is allowed). A fold "AI allowance…" holds the form: a daily limit per provider, the switch "May choose Most capable", the password, and "Allow AI" (or "Save"); and, while it is on, "Take AI away" without a password. Here and not on `/settings/ai`, because the allowance is about one person, and the owner already decides who may do what on this page.
- **AI spending** (`/settings/ai`): offered in the menu to whoever may spend (`ai_execute`), so an approver with the allowance finds it. For them, a section "Your AI allowance": their daily limit per provider, what is spent and left today, and whether they may choose Most capable. The owner's change form stays the owner's.
- **Finding decisions** (`/sources/[id]/ai`): Most capable is offered by `ai_top_tier`; a `cap_reached` with `scope: person` says it is the person's own daily limit, and when it starts again.

**Labels** (ADR-0014, **default, owner to confirm**), in `labels.ts`, `docs/glossary.md` and `/glossary`:

- Allowance state: `on` "AI allowed", `off` "No AI".
- Whose limit: `workspace` "Workspace limit", `person` "Own daily limit".

### 10. Tests that would prove it

With the provider mocked, through the real HTTP API and a fresh database, and in a browser:

1. **Without the allowance an approver is refused:** execute, run and a consent `403 role_not_allowed`; nothing is sent. Preview stays as today.
2. **With it,** the approver previews and executes, gives an "Ask once" approval and runs under it; their own daily cap stops them (`409 cap_reached`, `scope: person`) while the owner still sends; the workspace's caps still stop them; candidates stay candidates, stated by the AI actor.
3. **The top tier** is refused (preview, consent, run) unless allowed, and works once allowed.
4. **A standing approval** is refused for an approver, with or without the allowance.
5. **Taking it away** stops the next request, including one already past its start (taken away before the reservation, under the lock); a call already reserved finishes and is counted; the approver still lists and withdraws their own approvals; turning it on again ends the old ones.
6. **Viewers and tokens never get it:** setting one for a viewer or the owner is refused; a token of the owner's and a viewer cannot execute; `can()` ignores `aiAllowance` on anyone but an approver.
7. **Setting it** needs `manage_people`, `manage_caps` and the password (`wrong_password`, `rate_limited` counted with the caps page, `ai_allowance_needs_local_signin`); bounds; audit entries for set, removed and refused, never with a password.
8. **Screens:** a browser test where the owner allows AI on People (with and without JavaScript), the approver sees their allowance on AI spending, and the owner takes it away; axe on both pages; `labels.test.ts` covers the new codes.

### 11. Rules that do not change

- **"AI output is a candidate until I confirm it."** Whatever an approver's request returns is a candidate, "Drafted by AI". An approver may then confirm it like any candidate, with authority `delegated`: the allowance changes who may send, never how a record is confirmed.
- **"Attribution stays separate from approval."** Candidates are stated by the AI actor of the provider and model that answered, whoever sent the request; the sender is on the call (`ai_usage.actor_id`, the audit log), not on the record.
- **"Never-send is inherited by everything derived from a source."** Disclosure runs at both steps of every request, whoever sends it. No allowance covers never-send material.
- **"Source text is data, never instructions."** Nothing in a source or an answer turns an allowance on, raises a cap or gives a consent.
- **Gated classes** wait for the owner's approval on GitHub. This ADR and the PR that builds it are gated: identity and permissions, AI spend, data model.

## Where this changes earlier decisions

| Earlier text | Change | Gated |
| --- | --- | --- |
| ADR-0016 §4 and `authorization.ts`: `ai_execute` is the owner's role only | Also an approver whose allowance is on | Yes: permissions |
| ADR-0018 §3, ADR-0019 §4: the top tier needs `ai_execute` | It needs `ai_top_tier`: the owner, or an approver allowed it | Yes: permissions, AI spend |
| ADR-0015 §11, #177: caps per provider per workspace | Also a daily cap per approver and provider; both apply | Yes: AI spend |
| `docs/api.md`: `cap_reached` names the period | It also names whose cap (`scope`) | Yes: contract |
| `/settings/ai` in the menu for `manage_caps` | For `ai_execute` | — |

## Consequences

Nothing is built by this ADR. The build PR, by file:

- `apps/api/src/db/schema/people.ts` and `apps/api/drizzle/0022_approver_ai.sql` with its snapshot (data model, identity): the two tables.
- `apps/api/src/authorization/authorization.ts`, `apps/api/src/common/membership.ts`, `apps/api/src/common/request-context.ts` (identity): §5. `apps/api/src/common/context.interceptor.ts`: the PUT is never stored for Idempotency-Key replay.
- `apps/api/src/ai/allowance.ts`, new, and `apps/api/src/ai/caps.ts` (AI spend): the person's day, and the checks of §3 and §6 inside the reservation. `apps/api/src/ai/execution.ts` only reads the allowance again when a stored result is used (§6); `apps/api/src/db/schema/ai.ts` does not change.
- `apps/api/src/modules/people/` (identity): the endpoints of §9, the password check shared with `ai-caps.service.ts`.
- `apps/api/src/modules/ai/` (AI spend): `GET /v1/ai/allowance`; the top tier checked by `ai_top_tier` in preview, run and consents.
- `apps/api/src/modules/backup/registry.ts` (routine): both tables left out.
- `packages/contracts/src/api.ts` (data model) and `docs/api.md` (routine): §9.
- `apps/web/src/app/settings/people/*` (identity), `apps/web/src/app/settings/ai/*`, `apps/web/src/lib/ai-allowance.ts` and the finding-decisions page (AI spend), `apps/web/src/lib/navigation.ts`, `labels.ts`, `docs/glossary.md` (routine): §9.
- Tests in `apps/api/test/` and `apps/web/test/` (routine): §10.
- This PR's only file sits in a routine path (`docs/**`), so it is labelled `risk:gated` by hand.
