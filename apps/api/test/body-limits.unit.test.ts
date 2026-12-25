// The small body limit (common/body-limits.ts) against the contracts: every request schema, except those of the routes
// that keep a larger limit, fits in it at its largest, counting six bytes a character (a JSON \uXXXX escape). No database.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as contracts from '@poii/contracts';
import { z } from 'zod';
import { bodyLimitFor, SMALL_BODY_LIMIT } from '../src/common/body-limits.js';

const SMALL = Number(/^(\d+)mb$/.exec(SMALL_BODY_LIMIT)![1]) * 1024 * 1024;

/** Requests of the routes with a larger limit, or of none: MindMesh's is what POII sends, and a capture's route holds its own limit. */
const NOT_SMALL = new Set([
  'CreateSourceRequest', 'AddRevisionRequest', 'ConversationPreviewRequest', 'ConversationImportRequest', 'RestoreRequest',
  'MindMeshExecutionRequest', 'CaptureMessagesRequest',
]);
/** Items counted for a list whose contract names no maximum (a record's evidence and time conflicts, a pack's ids), each at its longest. */
const UNBOUNDED_ITEMS = 200;

type Schema = {
  $ref?: string; anyOf?: Schema[]; oneOf?: Schema[]; allOf?: Schema[]; enum?: unknown[]; const?: unknown; type?: string;
  properties?: Record<string, Schema>; items?: Schema; maxItems?: number; maxLength?: number; $defs?: Record<string, Schema>;
};
function largest(s: Schema | undefined, defs: Record<string, Schema>): number {
  if (!s) return 0;
  if (s.$ref) return largest(defs[s.$ref.split('/').pop()!], defs);
  const either = s.anyOf ?? s.oneOf;
  if (either) return Math.max(...either.map(x => largest(x, defs)));
  if (s.allOf) return s.allOf.reduce((n, x) => n + largest(x, defs), 0);
  if (s.enum) return Math.max(...s.enum.map(x => JSON.stringify(x).length));
  if (s.const !== undefined) return JSON.stringify(s.const).length;
  if (s.type === 'object') return Object.entries(s.properties ?? {}).reduce((n, [key, x]) => n + key.length + 4 + largest(x, defs), 2);
  if (s.type === 'array') return 2 + (largest(s.items, defs) + 1) * (s.maxItems ?? UNBOUNDED_ITEMS);
  if (s.type === 'string') return 2 + (s.maxLength ?? 64) * 6;
  return 24;
}

test('every request of the other routes fits in the small body limit', () => {
  const sizes = new Map<string, number>();
  for (const [name, value] of Object.entries(contracts)) {
    if (!name.endsWith('Request') || NOT_SMALL.has(name)) continue;
    const schema = z.toJSONSchema(value as unknown as z.ZodType, { io: 'input', unrepresentable: 'any' }) as Schema;
    sizes.set(name, largest(schema, schema.$defs ?? {}));
  }
  assert.ok(sizes.size > 40, `${sizes.size} request schemas read`);
  assert.deepEqual([...sizes].filter(([, bytes]) => bytes > SMALL), []);
});

test('the routes that carry a whole text, export, backup or part keep the larger limit, however the path is written', () => {
  const limit = (method: string, url: string, kind: 'json' | 'raw' = 'json') => bodyLimitFor({ method, url, originalUrl: url, headers: {} }, kind);
  for (const url of ['/v1/sources', '/V1/Sources/', '/v1/sources?x=1', '/v1/sources/a/revisions', '/v1/imports/conversations', '/v1/imports/conversations/preview', '/v1/restore']) {
    assert.equal(limit('POST', url), 'large', url);
    assert.equal(limit('PATCH', url), 'small', url);
  }
  assert.equal(limit('PUT', '/v1/uploads/a/parts/0', 'raw'), 'large');
  assert.equal(limit('PUT', '/v1/uploads/a/parts/0', 'json'), 'small');
  assert.equal(limit('POST', '/v1/sources', 'raw'), 'small');
  assert.equal(limit('POST', '/v1/mcp'), 'mcp');
  assert.equal(limit('POST', '/v1/captures/messages'), 'own');
  for (const url of ['/v1/records', '/v1/uploads', '/v1/import-batches', '/v1/sources/a', '/v1/sources/files', '/v1/sources/a/files', '/v1/nothing']) {
    assert.equal(limit('POST', url), 'small', url);
  }
});
