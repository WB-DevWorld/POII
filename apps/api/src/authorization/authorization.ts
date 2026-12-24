// The single authorization code path (ADR-0004, ADR-0009, ADR-0016 §4, docs/api.md capability table).
// A person's capabilities come from the role of their active membership in the workspace (workspace_member). The
// request context carries that role as `role` (common/membership.ts reads it on every request and before every job);
// a person without one holds nothing (fail closed). An agent_token reads and/or proposes, as its scopes allow. Every
// other actor holds nothing. No check compares an actor with "the owner": every check asks for a capability.
// ai_execute (#13): sending text to an AI provider spends budget; never a token. The owner's role holds it, and an
// approver only while the owner's per-person AI allowance is on (ADR-0022): `aiAllowance`, set by common/membership.ts
// from member_ai_allowance on every request, like `role`. ai_top_tier: choosing the top tier of model (ADR-0018 §3), the
// owner's role, or an approver whose allowance also allows the top tier. Every send reads the allowance again under the
// provider's lock (ai/allowance.ts), so taking it away stops the next request.
// ADR-0015 §13 connector: an ai_assistant acting through the connector reads and/or proposes, as the scopes of its
// connection and token allow (set only by the connector's token check), and never anything else: it never confirms,
// rejects, deletes or manages anything. An ai_assistant without them holds nothing, as before.
import { AppError } from '../common/errors.js';
import type { ActorRow } from '../db/types.js';

export type Capability =
  | 'read' | 'propose' | 'confirm' | 'delete' | 'ai_execute'
  // ADR-0016 slice 1: what used to be "a person with authority" or "the owner" in so many words. oversee_work: see and
  // act on everyone's jobs, uploads and import batches (without it, only one's own). manage_organising: the
  // workspace's organising rules (create, change, run, undo, remove) and merging or archiving labels.
  | 'backup' | 'restore' | 'manage_tokens' | 'manage_people' | 'oversee_work' | 'manage_organising'
  // ADR-0016 slice 2: create, list and revoke read-only share links, and see their view log. Owner only for now. A link
  // that includes never-send material also needs `delete` (as loosening a project's never-send default does), so that
  // stays the owner's even if `share` is given to another role later.
  | 'share'
  // ADR-0015 §11 (step 6): change the AI caps (daily and monthly, per provider). Owner only; the change also needs the
  // password entered again (modules/ai/ai-caps.service.ts), so a session left open is not enough.
  | 'manage_caps'
  // ADR-0015 §13: register connector clients, allow a connector to connect (consent), list and revoke connections. Owner
  // only for now; a connection works only while the person who allowed it still holds this capability.
  | 'manage_connectors'
  // ADR-0027: connect, change, read and disconnect work apps, whose keys POII keeps. Owner only; a connection's background
  // reading works only while the person who made it still holds this capability.
  | 'manage_work_apps'
  // ADR-0022: choose the top tier of AI model (ADR-0018 §3) in a preview, a run or a consent. The owner's role; an
  // approver only when the owner's AI allowance for them is on and allows the top tier.
  | 'ai_top_tier'
  // ADR-0016 §4: read and export the audit log (modules/identity/audit-log), only while POII_AUDIT_LOG_ENABLED=true. Owner only for now.
  | 'view_audit'
  // ADR-0016 Amendment 1, part B, only while POII_TEAM_ADMIN_ENABLED=true. manage_roles: change a person's role, end their
  // sign-ins and see the Team admin page (the owner, an admin). manage_admins: the same for an admin, and making or
  // removing one (the owner alone), so an admin never makes, changes or removes another.
  | 'manage_roles' | 'manage_admins';
export const capabilities: readonly Capability[] = [
  'read', 'propose', 'confirm', 'delete', 'ai_execute', 'backup', 'restore', 'manage_tokens', 'manage_people', 'oversee_work',
  'manage_organising', 'share', 'manage_caps', 'manage_connectors', 'manage_work_apps', 'ai_top_tier',
  'view_audit', 'manage_roles', 'manage_admins',
];

/**
 * The roles (ADR-0016 §4). Admin counts only while POII_TEAM_ADMIN_ENABLED=true: otherwise common/membership.ts gives a
 * stored admin the approver's role. Contributor is designed but off: adding it is a value of the `member_role` enum and a
 * line in ROLE_CAPABILITIES and ROLE_AUTHORITY.
 */
export type MemberRole = 'owner' | 'admin' | 'approver' | 'viewer';
export const memberRoles: readonly MemberRole[] = ['owner', 'admin', 'approver', 'viewer'];

const ROLE_CAPABILITIES: Record<MemberRole, ReadonlySet<Capability>> = {
  owner: new Set(capabilities),
  // ADR-0016 Amendment 1, part B: an approver who also runs the team: people, invitations, roles (not an admin's), the
  // audit log, everyone's jobs and the organising rules. No delete, tokens, caps, AI, connectors, share links, backup or
  // restore: those stay the owner's.
  admin: new Set<Capability>(['read', 'propose', 'confirm', 'manage_people', 'manage_roles', 'view_audit', 'oversee_work', 'manage_organising']),
  // Read; propose; confirm, reject and replace records, and confirm or reject label and link suggestions. No delete,
  // caps, tokens, settings, backup, restore, people, rules, label merges or archiving, share links, or anyone else's
  // jobs, uploads and import batches. AI only through the owner's allowance (APPROVER_AI below), never from the role.
  approver: new Set<Capability>(['read', 'propose', 'confirm']),
  viewer: new Set<Capability>(['read']),
};

/** ADR-0022: the only role an AI allowance can widen, and the only capabilities it adds. */
const APPROVER_AI: ReadonlySet<Capability> = new Set<Capability>(['ai_execute', 'ai_top_tier']);

/** Whether a role holds a capability by itself, without any allowance (the owner's role holds every one). */
export function roleHolds(role: MemberRole, capability: Capability): boolean {
  return ROLE_CAPABILITIES[role].has(capability);
}

/**
 * ADR-0022: the owner's AI allowance for an approver, as it stands for this request: present only while it is on.
 * `topTier`: the owner also allows the top tier.
 */
export interface AiAllowanceGrant {
  topTier: boolean;
}

/** The authority an approval carries (ADR-0005): the owner's own, or delegated to an admin or an approver. */
const ROLE_AUTHORITY: Record<MemberRole, 'owner' | 'delegated' | null> = { owner: 'owner', admin: 'delegated', approver: 'delegated', viewer: null };

/** Owner-token scopes. `propose` implies `read`. */
export type TokenScope = 'read' | 'propose';
/** ADR-0015 §13: connector scopes, the same two. `propose` implies `read`. */
export type ConnectorScope = TokenScope;
export const connectorScopes: readonly ConnectorScope[] = ['read', 'propose'];

/** What an ai_assistant may do through the connector: the scopes both its connection and its access token carry. */
export interface ConnectorAccess {
  scopes: readonly ConnectorScope[];
}

export type AuthorizableActor = Pick<ActorRow, 'kind' | 'authority' | 'revokedAt'> & {
  details?: Record<string, unknown> | null;
  /**
   * For a person: the role of their active membership in the request's workspace, set by common/membership.ts from
   * workspace_member. Never read from the actor row or from anything a request sends.
   */
  role?: MemberRole | null;
  /**
   * For an ai_assistant acting through the connector: set by the connector's token check (modules/connector) from the
   * active connection and the access token. Never read from the actor row or from anything a request sends.
   */
  connector?: ConnectorAccess | null;
  /**
   * ADR-0022: for an approver, the owner's AI allowance while it is on, set by common/membership.ts from
   * member_ai_allowance. Counts only for a person whose role is `approver`; never read from the actor row or from
   * anything a request sends.
   */
  aiAllowance?: AiAllowanceGrant | null;
};

/**
 * The scopes an agent_token actor carries. The token identity adapter always sets them from the token row.
 * An agent_token actor without a scopes array has no scopes at all (fail closed).
 */
export function tokenScopes(actor: AuthorizableActor): TokenScope[] {
  const raw = actor.details?.scopes;
  if (!Array.isArray(raw)) return [];
  return raw.filter((s): s is TokenScope => s === 'read' || s === 'propose');
}

/** The connector scopes of an ai_assistant (empty for any other actor, or one not acting through the connector). */
export function connectorScopesOf(actor: AuthorizableActor): ConnectorScope[] {
  if (actor.kind !== 'ai_assistant' || !actor.connector || !Array.isArray(actor.connector.scopes)) return [];
  return actor.connector.scopes.filter((s): s is ConnectorScope => s === 'read' || s === 'propose');
}

/** A person's role in the request's workspace, or null (not a person, or no active membership was resolved). */
export function roleOf(actor: AuthorizableActor): MemberRole | null {
  if (actor.kind !== 'person' || !actor.role) return null;
  return memberRoles.includes(actor.role) ? actor.role : null;
}

export function can(actor: AuthorizableActor, capability: Capability): boolean {
  if (actor.revokedAt) return false;
  if (actor.kind === 'person') {
    const role = roleOf(actor);
    if (role === null) return false;
    if (ROLE_CAPABILITIES[role].has(capability)) return true;
    return role === 'approver' && APPROVER_AI.has(capability) && aiAllowanceAllows(actor.aiAllowance, capability);
  }
  if (actor.kind === 'agent_token' || actor.kind === 'ai_assistant') {
    const scopes = actor.kind === 'agent_token' ? tokenScopes(actor) : connectorScopesOf(actor);
    if (capability === 'read') return scopes.includes('read') || scopes.includes('propose');
    if (capability === 'propose') return scopes.includes('propose');
    return false;
  }
  return false;
}

/** ADR-0022: an allowance in force gives `ai_execute`, and `ai_top_tier` only when it allows the top tier. */
function aiAllowanceAllows(grant: AiAllowanceGrant | null | undefined, capability: Capability): boolean {
  if (!grant || typeof grant !== 'object') return false;
  if (capability === 'ai_execute') return true;
  return capability === 'ai_top_tier' && grant.topTier === true;
}

export function capabilitiesOf(actor: AuthorizableActor): Record<Capability, boolean> {
  return Object.fromEntries(capabilities.map(c => [c, can(actor, c)])) as Record<Capability, boolean>;
}

/**
 * The authority an approval by this actor is recorded with: `owner` for the owner, `delegated` for an approver,
 * null when the actor cannot confirm (ADR-0005: the approval names who confirmed; attribution stays separate).
 */
export function approvalAuthority(actor: AuthorizableActor): 'owner' | 'delegated' | null {
  if (!can(actor, 'confirm')) return null;
  const role = roleOf(actor);
  return role ? ROLE_AUTHORITY[role] : null;
}

/**
 * Throws 403 unless the actor holds the capability. A person whose role does not allow it gets `role_not_allowed`
 * (with the role and the capability in `details`); a token whose scopes do not cover a read or propose call gets
 * `scope_required`; a token asking for anything else gets `authority_required`; an actor that cannot use the API at
 * all gets `forbidden`.
 */
export function requireCapability(actor: AuthorizableActor, capability: Capability): void {
  if (can(actor, capability)) return;
  if (actor.revokedAt) throw new AppError(403, 'forbidden', 'This actor has been revoked');
  const role = roleOf(actor);
  if (role) {
    throw new AppError(403, 'role_not_allowed', `Your role (${role}) does not allow this: it needs the ${capability} capability`, { role, capability });
  }
  if ((actor.kind === 'agent_token' || actor.kind === 'ai_assistant') && (capability === 'read' || capability === 'propose') && can(actor, 'read')) {
    throw new AppError(403, 'scope_required', `This token's scopes do not include ${capability}`);
  }
  if (can(actor, 'read')) {
    throw new AppError(403, 'authority_required', `This action needs a person with authority (capability: ${capability})`);
  }
  throw new AppError(403, 'forbidden', `Actor kind ${actor.kind} may not use this capability (${capability})`);
}

/** Creating, listing and revoking owner tokens: the `manage_tokens` capability (the owner's role), never a token. */
export function canManageAccess(actor: AuthorizableActor): boolean {
  return can(actor, 'manage_tokens');
}

/** requireCapability(actor, 'manage_tokens'), keeping the `owner_required` code the token routes have always answered. */
export function requireAccessManagement(actor: AuthorizableActor): void {
  if (canManageAccess(actor)) return;
  if (actor.revokedAt) throw new AppError(403, 'forbidden', 'This actor has been revoked');
  if (can(actor, 'read')) throw new AppError(403, 'owner_required', 'Only the owner can manage tokens');
  throw new AppError(403, 'forbidden', `Actor kind ${actor.kind} may not manage tokens`);
}
