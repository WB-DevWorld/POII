// Lists the records that more than one confirmed record replaced, and the loops of replacements: cases a confirmation
// refuses now (modules/records/replacements.ts), which older data or a restored older backup can still hold.
// `pnpm --filter @poii/api replacements:check` locally, `node dist/ops/replacements-check.js` in the image. Reads
// DATABASE_URL only, in a read-only transaction, and changes nothing. Prints one JSON line per case, ids only, and a
// summary. Exits 0 when there is no case, 2 when there is one, 1 when the check could not run
// (docs/runbooks/rollback-and-restore.md §4).
//
//   replacements-check [--workspace <id>]
import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import { createDb } from '../db/client.js';
import { replacementLinks } from '../modules/records/replacements.js';

export type ReplacementLink = { workspaceId: string; replaced: string; by: string };
export type ReplacementCases = {
  moreThanOnce: Array<{ workspaceId: string; recordId: string; replacedBy: string[] }>;
  loops: Array<{ workspaceId: string; recordIds: string[] }>;
};

/** The ids reached from `start` along `edges`; `start` itself only when a path leads back to it. */
function reached(edges: ReadonlyMap<string, readonly string[]>, start: string): Set<string> {
  const seen = new Set<string>();
  const todo = [start];
  for (let id = todo.pop(); id; id = todo.pop()) {
    for (const next of edges.get(id) ?? []) if (!seen.has(next)) { seen.add(next); todo.push(next); }
  }
  return seen;
}

export function replacementCases(links: readonly ReplacementLink[]): ReplacementCases {
  const workspaceOf = new Map<string, string>();
  const replacedBy = new Map<string, string[]>();
  const replaces = new Map<string, string[]>();
  for (const { workspaceId, replaced, by } of links) {
    workspaceOf.set(replaced, workspaceId).set(by, workspaceId);
    replacedBy.set(replaced, [...(replacedBy.get(replaced) ?? []), by]);
    replaces.set(by, [...(replaces.get(by) ?? []), replaced]);
  }
  const moreThanOnce = [...replacedBy].filter(([, by]) => by.length > 1)
    .map(([recordId, by]) => ({ workspaceId: workspaceOf.get(recordId)!, recordId, replacedBy: [...by].sort() }));
  // A record nothing replaced is in no loop, and neither is one replaced only by such records: what is left holds the loops.
  const left = new Map([...replacedBy].map(([id, by]) => [id, by.length]));
  const free = [...workspaceOf.keys()].filter(id => !left.has(id));
  for (let id = free.pop(); id; id = free.pop()) {
    for (const older of replaces.get(id) ?? []) {
      const n = left.get(older)! - 1;
      if (n) left.set(older, n);
      else { left.delete(older); free.push(older); }
    }
  }
  const loops: ReplacementCases['loops'] = [];
  const done = new Set<string>();
  for (const id of left.keys()) {
    if (done.has(id)) continue;
    const newer = reached(replacedBy, id);
    if (!newer.has(id)) continue;
    const older = reached(replaces, id);
    const recordIds = [...newer].filter(other => older.has(other)).sort();
    for (const other of recordIds) done.add(other);
    loops.push({ workspaceId: workspaceOf.get(id)!, recordIds });
  }
  return { moreThanOnce, loops };
}

export function workspaceFrom(args: string[]): string | null {
  if (!args.length) return null;
  const id = args[1];
  if (args.length !== 2 || args[0] !== '--workspace' || !id || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) {
    throw new Error('Usage: replacements-check [--workspace <workspace id>]');
  }
  return id.toLowerCase();
}

export async function main(
  env: NodeJS.ProcessEnv = process.env, args: string[] = process.argv.slice(2),
  log = (event: Record<string, unknown>) => console.info(JSON.stringify(event)),
): Promise<ReplacementCases> {
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) throw new Error('Missing DATABASE_URL');
  const workspaceId = workspaceFrom(args);
  const db = createDb(databaseUrl, 1);
  try {
    const links = await db.orm.transaction(async tx => (await tx.execute<ReplacementLink>(sql`
      SELECT workspace_id AS "workspaceId", replaced, by_id AS "by"
      FROM (${replacementLinks(workspaceId ? sql`s.workspace_id = ${workspaceId}` : undefined)}) l
      ORDER BY workspace_id, replaced, by_id`)).rows, { accessMode: 'read only' });
    const cases = replacementCases(links);
    for (const c of cases.moreThanOnce) log({ event: 'replacements.check.more_than_once', ...c });
    for (const c of cases.loops) log({ event: 'replacements.check.loop', ...c });
    log({ event: 'replacements.check.finished', moreThanOnce: cases.moreThanOnce.length, loops: cases.loops.length });
    return cases;
  } finally {
    await db.close();
  }
}

export const exitCodeOf = (cases: ReplacementCases): 0 | 2 => (cases.moreThanOnce.length || cases.loops.length ? 2 : 0);

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    process.exitCode = exitCodeOf(await main());
  } catch (error) {
    console.error(JSON.stringify({ event: 'replacements.check.error', error: error instanceof Error ? error.message : String(error) }));
    process.exitCode = 1;
  }
}
