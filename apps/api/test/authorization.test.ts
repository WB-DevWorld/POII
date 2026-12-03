import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  approvalAuthority, can, capabilities, capabilitiesOf, requireCapability, roleOf, type AuthorizableActor, type Capability,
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
  'propose', 'confirm', 'delete', 'ai_execute', 'backup', 'restore', 'manage_tokens', 'manage_people', 'oversee_work', 'manage_organising',
  'share', 'manage_caps',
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
  for (const c of ['delete', 'ai_execute', 'backup', 'restore', 'manage_tokens', 'manage_people', 'oversee_work', 'manage_organising', 'share', 'manage_caps'] as const) {
    assert.equal(code(approver, c), 'role_not_allowed', c);
  }
  try {
    requireCapability(approver, 'delete');
  } catch (error) {
    assert.deepEqual((error as AppError).details, { role: 'approver', capability: 'delete' });
  }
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
  assert.equal(roleOf({ ...plainPerson, role: 'admin' as never }), null, 'a role release one does not know is no role');
});

test('authorization: an agent token reads and proposes but never confirms or deletes', () => {
  assert.equal(code(token, 'read'), null);
  assert.equal(code(token, 'propose'), null);
  for (const c of ['confirm', 'delete', 'ai_execute', 'backup', 'restore', 'manage_tokens', 'manage_people', 'oversee_work', 'manage_organising', 'share', 'manage_caps'] as const) {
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
