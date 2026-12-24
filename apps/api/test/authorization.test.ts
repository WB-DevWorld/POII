import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  approvalAuthority, can, capabilities, capabilitiesOf, requireCapability, roleHolds, roleOf, type AuthorizableActor, type Capability,
} from '../src/authorization/authorization.js';
import { AppError } from '../src/common/errors.js';

// ADR-0016: a person's capabilities come from the role of their active membership (`role`), never from `authority`.
const owner: AuthorizableActor = { kind: 'person', authority: 'owner', revokedAt: null, role: 'owner' };
const approver: AuthorizableActor = { kind: 'person', authority: 'delegated', revokedAt: null, role: 'approver' };
const viewer: AuthorizableActor = { kind: 'person', authority: null, revokedAt: null, role: 'viewer' };
/** A person whose membership was not resolved (removed, or never a member): holds nothing, whatever its authority says. */
const ownerWithoutMembership: AuthorizableActor = { kind: 'person', authority: 'owner', revokedAt: null };
const plainPerson: AuthorizableActor = { kind: 'person', authority: null, revokedAt: null };
const token: AuthorizableActor = { kind: 'agent_token', authority: null, revokedAt: null, details: { scopes: ['read', 'propose'] } };
const revokedToken: AuthorizableActor = { kind: 'agent_token', authority: null, revokedAt: new Date(), details: { scopes: ['read', 'propose'] } };
const assistant: AuthorizableActor = { kind: 'ai_assistant', authority: null, revokedAt: null, role: 'owner' };
const system: AuthorizableActor = { kind: 'system', authority: null, revokedAt: null };
const revokedOwner: AuthorizableActor = { kind: 'person', authority: 'owner', revokedAt: new Date(), role: 'owner' };

const writes: Capability[] = [
  'propose', 'confirm', 'delete', 'ai_execute', 'ai_top_tier', 'backup', 'restore', 'manage_tokens', 'manage_people', 'oversee_work',
  'manage_organising', 'share', 'manage_caps', 'manage_connectors', 'view_audit', 'manage_roles', 'manage_admins',
];

function code(actor: AuthorizableActor, capability: Capability): string | null {
  try {
    requireCapability(actor, capability);
    return null;
  } catch (error) {
    assert.ok(error instanceof AppError);
    assert.equal(error.status, 403);
    return error.code;
  }
}

test('authorization: the owner role holds every capability', () => {
  for (const c of capabilities) assert.equal(code(owner, c), null, c);
  assert.deepEqual(capabilitiesOf(owner), Object.fromEntries(capabilities.map(c => [c, true])));
  assert.equal(roleOf(owner), 'owner');
});

test('authorization: an approver reads, proposes and confirms, and nothing else', () => {
  for (const c of ['read', 'propose', 'confirm'] as const) assert.equal(code(approver, c), null, c);
  for (const c of ['delete', 'ai_execute', 'ai_top_tier', 'backup', 'restore', 'manage_tokens', 'manage_people', 'oversee_work', 'manage_organising', 'share', 'manage_caps', 'manage_connectors', 'view_audit', 'manage_roles', 'manage_admins'] as const) {
    assert.equal(code(approver, c), 'role_not_allowed', c);
  }
  try {
    requireCapability(approver, 'delete');
  } catch (error) {
    assert.deepEqual((error as AppError).details, { role: 'approver', capability: 'delete' });
  }
});

test('authorization: an admin runs the team, and never holds what stays the owner\'s', () => {
  const admin: AuthorizableActor = { kind: 'person', authority: null, revokedAt: null, role: 'admin', aiAllowance: { topTier: true } };
  const held: Capability[] = ['read', 'propose', 'confirm', 'manage_people', 'manage_roles', 'view_audit', 'oversee_work', 'manage_organising'];
  for (const c of capabilities) assert.equal(code(admin, c), held.includes(c) ? null : 'role_not_allowed', c);
  assert.equal(approvalAuthority(admin), 'delegated');
});

test('authorization: a viewer only reads', () => {
  assert.equal(code(viewer, 'read'), null);
  for (const c of writes) assert.equal(code(viewer, c), 'role_not_allowed', c);
});

test('authorization: the authority an approval is recorded with comes from the role', () => {
  assert.equal(approvalAuthority(owner), 'owner');
  assert.equal(approvalAuthority(approver), 'delegated');
  assert.equal(approvalAuthority(viewer), null);
  assert.equal(approvalAuthority(token), null);
  assert.equal(approvalAuthority(ownerWithoutMembership), null);
});

test('authorization: a person without a resolved membership holds nothing (fail closed), whatever the actor row says', () => {
  for (const actor of [ownerWithoutMembership, plainPerson]) {
    assert.equal(roleOf(actor), null);
    for (const c of capabilities) {
      assert.equal(can(actor, c), false, c);
      assert.equal(code(actor, c), 'forbidden', c);
    }
  }
  assert.equal(roleOf({ ...plainPerson, role: 'contributor' as never }), null, 'a role POII does not have is no role');
});

test('authorization: an agent token reads and proposes but never confirms or deletes', () => {
  assert.equal(code(token, 'read'), null);
  assert.equal(code(token, 'propose'), null);
  for (const c of ['confirm', 'delete', 'ai_execute', 'ai_top_tier', 'backup', 'restore', 'manage_tokens', 'manage_people', 'oversee_work', 'manage_organising', 'share', 'manage_caps', 'manage_connectors', 'view_audit', 'manage_roles', 'manage_admins'] as const) {
    assert.equal(code(token, c), 'authority_required', c);
  }
});

test('authorization: AI actors and the system actor are denied, even with a role set', () => {
  for (const actor of [assistant, system]) {
    for (const c of capabilities) {
      assert.equal(can(actor, c), false);
      assert.equal(code(actor, c), 'forbidden');
    }
  }
});

test('authorization: revocation takes effect immediately', () => {
  for (const actor of [revokedToken, revokedOwner]) for (const c of capabilities) assert.equal(code(actor, c), 'forbidden');
});

test('authorization: share links (ADR-0016 slice 2) are the owner\'s; including never-send also needs delete, which only the owner holds', () => {
  assert.equal(code(owner, 'share'), null);
  assert.equal(code(owner, 'delete'), null);
  assert.deepEqual([code(approver, 'share'), code(viewer, 'share'), code(token, 'share')], ['role_not_allowed', 'role_not_allowed', 'authority_required']);
  for (const actor of [approver, viewer, token]) assert.equal(can(actor, 'delete'), false, 'never-send stays with the owner even if share is widened');
  assert.ok(capabilities.includes('share'));
});

// ADR-0015 §13 connector.
const connectorRead: AuthorizableActor = { kind: 'ai_assistant', authority: null, revokedAt: null, connector: { scopes: ['read'] } };
const connectorPropose: AuthorizableActor = { kind: 'ai_assistant', authority: null, revokedAt: null, connector: { scopes: ['read', 'propose'] } };

test('authorization: an assistant through the connector reads (and proposes with that scope) but never confirms, deletes or manages anything', () => {
  assert.equal(code(connectorRead, 'read'), null);
  assert.equal(code(connectorRead, 'propose'), 'scope_required');
  assert.equal(code(connectorPropose, 'read'), null);
  assert.equal(code(connectorPropose, 'propose'), null);
  for (const actor of [connectorRead, connectorPropose]) {
    for (const c of ['confirm', 'delete', 'ai_execute', 'ai_top_tier', 'backup', 'restore', 'manage_tokens', 'manage_people', 'oversee_work', 'manage_organising', 'share', 'manage_caps', 'manage_connectors', 'view_audit', 'manage_roles', 'manage_admins'] as const) {
      assert.equal(code(actor, c), 'authority_required', c);
    }
    assert.equal(approvalAuthority(actor), null, 'its approvals would carry no authority: it cannot confirm');
  }
});

test('authorization: connector scopes count only on an ai_assistant, only as set by the token check, and not once revoked', () => {
  // The same field on any other kind is ignored; scopes in the actor row's details are never read for an assistant.
  assert.equal(can({ ...system, connector: { scopes: ['read'] } }, 'read'), false);
  assert.equal(can({ ...plainPerson, connector: { scopes: ['read'] } }, 'read'), false);
  assert.equal(can({ kind: 'ai_assistant', authority: null, revokedAt: null, details: { scopes: ['read', 'propose'] } }, 'read'), false);
  assert.equal(can({ ...connectorRead, connector: { scopes: ['confirm' as never, 'delete' as never] } }, 'read'), false);
  assert.equal(code({ ...connectorPropose, revokedAt: new Date() }, 'read'), 'forbidden');
});

test('authorization: connecting assistants (manage_connectors) is for the owner alone', () => {
  assert.equal(code(owner, 'manage_connectors'), null);
  assert.deepEqual([code(approver, 'manage_connectors'), code(viewer, 'manage_connectors')], ['role_not_allowed', 'role_not_allowed']);
  assert.ok(capabilities.includes('manage_connectors'));
});

// ADR-0022: the approver's own AI allowance.
const allowed: AuthorizableActor = { ...approver, aiAllowance: { topTier: false } };
const allowedTop: AuthorizableActor = { ...approver, aiAllowance: { topTier: true } };

test('authorization: an approver with the owner’s AI allowance may spend (ai_execute), and the top tier only when allowed', () => {
  assert.equal(code(allowed, 'ai_execute'), null);
  assert.equal(code(allowed, 'ai_top_tier'), 'role_not_allowed');
  assert.deepEqual((() => { try { requireCapability(allowed, 'ai_top_tier'); } catch (error) { return (error as AppError).details; } })(), { role: 'approver', capability: 'ai_top_tier' });
  assert.equal(code(allowedTop, 'ai_execute'), null);
  assert.equal(code(allowedTop, 'ai_top_tier'), null);
  // Nothing else comes with it: never manage_caps (no standing approval, no workspace caps), never delete or people.
  for (const actor of [allowed, allowedTop]) {
    for (const c of ['delete', 'backup', 'restore', 'manage_tokens', 'manage_people', 'oversee_work', 'manage_organising', 'share', 'manage_caps', 'manage_connectors', 'view_audit', 'manage_roles', 'manage_admins'] as const) {
      assert.equal(code(actor, c), 'role_not_allowed', c);
    }
    assert.equal(approvalAuthority(actor), 'delegated', 'their confirmations stay delegated');
  }
  assert.equal(roleHolds('approver', 'ai_execute'), false, 'the role alone never spends');
  assert.equal(roleHolds('owner', 'ai_top_tier'), true);
});

test('authorization: the allowance counts only on an approver; a viewer, a token, an assistant or a revoked person never gets it', () => {
  for (const grant of [{ topTier: false }, { topTier: true }]) {
    for (const actor of [
      { ...viewer, aiAllowance: grant },
      { ...plainPerson, aiAllowance: grant },
      { ...token, aiAllowance: grant },
      { ...connectorPropose, aiAllowance: grant },
      { ...assistant, aiAllowance: grant },
      { ...system, aiAllowance: grant },
      { ...approver, aiAllowance: grant, revokedAt: new Date() },
    ]) {
      assert.equal(can(actor, 'ai_execute'), false, `${actor.kind}/${actor.role ?? '-'}`);
      assert.equal(can(actor, 'ai_top_tier'), false, `${actor.kind}/${actor.role ?? '-'}`);
    }
  }
  // Not a grant: null, or something a request might have smuggled in.
  for (const aiAllowance of [null, undefined, true as never, 'on' as never]) {
    assert.equal(can({ ...approver, aiAllowance }, 'ai_execute'), false, String(aiAllowance));
  }
  assert.equal(can({ ...approver, aiAllowance: { topTier: 'yes' as never } }, 'ai_top_tier'), false);
  // The owner needs no allowance and holds the top tier by role.
  assert.equal(code(owner, 'ai_top_tier'), null);
  assert.equal(code(token, 'ai_top_tier'), 'authority_required');
});
