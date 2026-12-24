// The audit log page's helpers (lib/audit-log.ts): what the address asks for, the API's filters, and the words.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { actionWords, auditApiPath, auditExportApiPath, auditExportHref, auditHref, parseAuditPlace } from '../src/lib/audit-log';

const ACTOR = '0b7a6c1e-2f3d-7a5b-8c9d-0e1f2a3b4c5d';

test('only valid filters are taken from the address', () => {
  assert.deepEqual(parseAuditPlace({ area: 'ai', from: '2026-12-01', to: '2026-12-31', actorId: ACTOR, cursor: 'abc' }),
    { area: 'ai', from: '2026-12-01', to: '2026-12-31', actorId: ACTOR, cursor: 'abc' });
  assert.deepEqual(parseAuditPlace({ area: 'toString', from: '2026-02-30', to: 'soon', actorId: '../x', cursor: 'x'.repeat(201) }), {});
  assert.deepEqual(parseAuditPlace({ area: ['ai', 'out'], from: '' }), {});
});

test('days are whole UTC days, the last one included; a download leaves the page out', () => {
  const place = { from: '2026-12-31', to: '2026-12-31', area: 'access' as const, cursor: 'abc' };
  const api = new URL(auditApiPath(place), 'http://x').searchParams;
  assert.equal(api.get('from'), '2026-12-31T00:00:00Z');
  assert.equal(api.get('to'), '2027-01-01T00:00:00.000Z');
  assert.equal(api.get('cursor'), 'abc');
  assert.equal(new URL(auditExportApiPath(place, 'csv'), 'http://x').searchParams.has('cursor'), false);
  assert.equal(auditExportHref(place, 'jsonl'), '/settings/audit/export?from=2026-12-31&to=2026-12-31&area=access&format=jsonl');
  assert.equal(auditHref({}), '/settings/audit');
});

test('every action reads as words', () => {
  assert.equal(actionWords('auth.signed_in'), 'Signed in');
  assert.equal(actionWords('member.removed'), 'Member removed');
  assert.equal(actionWords('ai.cap_changed'), 'AI cap changed');
});
