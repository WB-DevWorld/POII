// ADR-0015 targets, search speed: fills a fresh, migrated database with a synthetic workspace of made-up sources
// (ops/synthetic-text.ts), for ops/search-speed.ts to measure. Never runs in CI at size; docs/runbooks/search-speed.md.
//
//   DATABASE_URL=… pnpm --filter @poii/api synthetic:workspace --sources 2000 --mb 1000 [--seed poii] [--workers 3] [--originals]
//   node dist/ops/synthetic-workspace.js … (in the API image)
//
// It writes what an import writes, to the same tables and indexes: the source, its revisions (with the generated
// whole-text tsvector), the passages and identifiers through the real writePassages (domain/passages.ts cuts them;
// their tsvectors and the GIN index are built by PostgreSQL as for any import), and an arrival per revision. Records
// with one piece of evidence each cite a span of the current text. Left out, because search reads none of them: the
// stored original bytes (storage_key is null), audit events, record versions, folders and labels. With --originals the
// original bytes are stored too, as an import stores them (the revision's UTF-8 text under sources/<source>/<revision>
// in the storage at POII_STORAGE_LOCAL_DIR), for the backup drill at size (docs/runbooks/backup-and-restore-drill.md §9).
//
// Refuses any database that already has a workspace, so it can never write into a real one. Records its parameters
// in instance_info (key poii.synthetic-workspace), which search-speed reads. Ends with VACUUM (ANALYZE), as autovacuum
// would after a large import. Prints JSON lines; never the database address.
import { fileURLToPath } from 'node:url';
import { eq, sql } from 'drizzle-orm';
import { bootstrapOwnerWorkspace } from '../adapters/local-owner.identity.js';
import { LocalFsStorage } from '../adapters/local-fs.storage.js';
import { newId, sha256Hex } from '../common/util.js';
import { createDb, type Db } from '../db/client.js';
import { actor, instanceInfo, record, recordEvidence, source, sourceArrival, sourceRevision, workspace } from '../db/schema/index.js';
import { computeLocator } from '../domain/locator.js';
import { normalisedSha256 } from '../domain/normalise.js';
import { countLines } from '../domain/text.js';
import { writePassages } from '../modules/sources/passages.js';
import type { StoragePort } from '../ports/storage.js';
import { planSizes, SYNTHETIC_TEXT_VERSION, syntheticSource, type AssistantActors, type SyntheticPlan } from './synthetic-text.js';

/** instance_info key of the marker a synthetic database carries. */
export const SYNTHETIC_MARKER_KEY = 'poii.synthetic-workspace';

export interface SyntheticMarker {
  format: 'poii.synthetic-workspace';
  textVersion: number;
  seed: string;
  sources: number;
  /** The requested size of the current revisions, in millions of characters (MB of mostly ASCII text). */
  mb: number;
  state: 'filling' | 'complete';
  startedAt: string;
  finishedAt?: string;
}

export interface FillOptions {
  sources: number;
  mb: number;
  seed: string;
  /** Sources written at once, each in its own transaction. */
  workers: number;
  /** Store each revision's original bytes here, as an import does; absent: storage_key stays null. */
  originals?: StoragePort;
  log?: (event: Record<string, unknown>) => void;
}

export interface FillResult {
  sources: number;
  revisions: number;
  passages: number;
  records: number;
  neverSend: number;
  /** Original files stored (one per revision with --originals, else 0). */
  originals: number;
  /** UTF-8 bytes of the current revisions, and of every revision. */
  currentTextBytes: number;
  allTextBytes: number;
  writeMs: number;
  vacuumMs: number;
  databaseBytes: number;
}

/** Reads the marker of a synthetic database; null when the database is not one. */
export async function readMarker(db: Db): Promise<SyntheticMarker | null> {
  const row = (await db.orm.select({ value: instanceInfo.value }).from(instanceInfo).where(eq(instanceInfo.key, SYNTHETIC_MARKER_KEY)))[0];
  return row ? JSON.parse(row.value) as SyntheticMarker : null;
}

async function writeMarker(db: Db, marker: SyntheticMarker): Promise<void> {
  const value = JSON.stringify(marker);
  await db.orm.insert(instanceInfo).values({ key: SYNTHETIC_MARKER_KEY, value })
    .onConflictDoUpdate({ target: instanceInfo.key, set: { value, updatedAt: new Date() } });
}

async function assistantActor(db: Db, workspaceId: string, provider: 'chatgpt' | 'claude'): Promise<string> {
  const id = newId();
  await db.orm.insert(actor).values({
    id, workspaceId, kind: 'ai_assistant', displayName: provider === 'chatgpt' ? 'ChatGPT (imported)' : 'Claude (imported)', authority: null,
    details: { provider, importedFrom: `${provider}-export`, purpose: 'attribution of imported assistant messages' },
  });
  return id;
}

/** The key an import stores a revision's original under (revisionStorageKey in modules/sources/sources.service.ts). */
const originalKey = (sourceId: string, revisionId: string) => `sources/${sourceId}/${revisionId}`;

/** Writes one source with its revisions, passages, arrivals and records (and originals), in one transaction. */
async function writeSource(
  db: Db, plan: SyntheticPlan, index: number, ids: { workspaceId: string; ownerId: string; actors: AssistantActors }, originals?: StoragePort,
): Promise<{ revisions: number; passages: number; records: number; neverSend: boolean; currentBytes: number; allBytes: number }> {
  const s = syntheticSource(plan, index, ids.actors);
  let passages = 0;
  let allBytes = 0;
  let currentBytes = 0;
  await db.orm.transaction(async tx => {
    await tx.insert(source).values({
      id: s.id, workspaceId: ids.workspaceId, title: s.title, kind: s.kind, mediaType: s.mediaType, origin: s.origin,
      originKey: s.originKey, aiAllowed: s.aiAllowed, createdByActorId: ids.ownerId,
    });
    for (const [n, revision] of s.revisions.entries()) {
      const bytes = Buffer.byteLength(revision.text, 'utf8');
      const sha = sha256Hex(revision.text);
      const storageKey = originals ? originalKey(s.id, revision.id) : null;
      await tx.insert(sourceRevision).values({
        id: revision.id, sourceId: s.id, revisionNo: n + 1, contentText: revision.text, contentSha256: sha, byteLength: bytes,
        lineCount: countLines(revision.text), storageKey, note: revision.note, createdByActorId: ids.ownerId,
        normalisedSha256: normalisedSha256(revision.text),
      });
      if (originals && storageKey) await originals.put(storageKey, Buffer.from(revision.text, 'utf8'));
      passages += await writePassages(tx, {
        id: revision.id, sourceId: s.id, workspaceId: ids.workspaceId, contentText: revision.text, origin: s.origin, title: s.title,
        createdByActorId: ids.ownerId,
      });
      await tx.insert(sourceArrival).values({
        id: newId(), workspaceId: ids.workspaceId, sourceId: s.id, revisionId: revision.id, outcome: n === 0 ? 'created' : 'revision_added',
        actorId: ids.ownerId, kind: s.kind, title: s.title, fileName: typeof s.origin.fileName === 'string' ? s.origin.fileName : null,
        originKey: s.originKey, origin: s.origin, contentSha256: sha, byteLength: bytes, aiAllowedRequested: s.aiAllowed,
      });
      allBytes += bytes;
      currentBytes = bytes;
    }
    const current = s.revisions[s.revisions.length - 1]!;
    for (const r of s.records) {
      await tx.insert(record).values({
        id: r.id, workspaceId: ids.workspaceId, kind: r.kind, title: r.title, body: r.body, reviewState: r.reviewState,
        statedRole: r.statedRole, statedByActorId: r.statedRole === 'assistant' ? ids.actors[s.kind === 'import' && s.origin.provider === 'claude' ? 'claude' : 'chatgpt'] : null,
        statedName: r.statedName, statementMode: 'quoted', aiAllowed: s.aiAllowed, createdByActorId: ids.ownerId,
        ...(r.reviewState === 'rejected' ? { rejectedAt: new Date(), rejectionReason: 'Not what was agreed.' } : {}),
      });
      await tx.insert(recordEvidence).values({
        id: newId(), recordId: r.id, sourceId: s.id, originalSourceId: s.id, revisionId: current.id,
        locator: computeLocator(current.text, current.id, r.span.startChar, r.span.endChar) as unknown as Record<string, unknown>,
      });
    }
  });
  return { revisions: s.revisions.length, passages, records: s.records.length, neverSend: !s.aiAllowed, currentBytes, allBytes };
}

/** The tables search reads or the fill wrote; VACUUM (ANALYZE) runs on each. */
const VACUUMED = ['source', 'source_revision', 'source_passage', 'source_identifier', 'source_arrival', 'record', 'record_evidence', 'actor'];

export async function fillSyntheticWorkspace(databaseUrl: string, options: FillOptions): Promise<FillResult> {
  const { sources, mb, seed, workers, originals, log = () => undefined } = options;
  if (!Number.isInteger(sources) || sources < 1 || sources > 100_000) throw new Error('--sources takes a whole number from 1 to 100000');
  if (!Number.isFinite(mb) || mb <= 0 || mb > 20_000) throw new Error('--mb takes a number above 0 and at most 20000');
  if (!Number.isInteger(workers) || workers < 1 || workers > 16) throw new Error('--workers takes a whole number from 1 to 16');
  const db = createDb(databaseUrl, workers + 1);
  try {
    const existing = Number((await db.orm.select({ n: sql<number>`count(*)` }).from(workspace))[0]!.n);
    if (existing > 0 || await readMarker(db)) {
      throw new Error('This database already has a workspace: fill only a fresh, migrated database made for this');
    }
    const marker: SyntheticMarker = {
      format: 'poii.synthetic-workspace', textVersion: SYNTHETIC_TEXT_VERSION, seed, sources, mb, state: 'filling', startedAt: new Date().toISOString(),
    };
    await writeMarker(db, marker);
    // The same owner workspace the local-owner identity creates on the first request.
    const { actor: owner, workspace: ws } = await bootstrapOwnerWorkspace(db, 'Owner', 'local-owner');
    const actors: AssistantActors = { chatgpt: await assistantActor(db, ws.id, 'chatgpt'), claude: await assistantActor(db, ws.id, 'claude') };
    const plan: SyntheticPlan = { seed, sources, sizes: planSizes(seed, sources, mb * 1_000_000) };
    const ids = { workspaceId: ws.id, ownerId: owner.id, actors };
    const totals = { sources: 0, revisions: 0, passages: 0, records: 0, neverSend: 0, originals: 0, currentTextBytes: 0, allTextBytes: 0 };
    const started = Date.now();
    const every = Math.max(1, Math.floor(sources / 20));
    let next = 0;
    log({ event: 'synthetic.fill.started', sources, mb, seed, workers, originals: originals !== undefined });
    await Promise.all(Array.from({ length: workers }, async () => {
      for (let index = next++; index < sources; index = next++) {
        const written = await writeSource(db, plan, index, ids, originals);
        totals.sources++;
        totals.revisions += written.revisions;
        totals.originals += originals ? written.revisions : 0;
        totals.passages += written.passages;
        totals.records += written.records;
        totals.neverSend += written.neverSend ? 1 : 0;
        totals.currentTextBytes += written.currentBytes;
        totals.allTextBytes += written.allBytes;
        if (totals.sources % every === 0 || totals.sources === sources) {
          log({ event: 'synthetic.fill.progress', ...totals, mbWritten: Math.round(totals.allTextBytes / 1e5) / 10, seconds: Math.round((Date.now() - started) / 1000) });
        }
      }
    }));
    const writeMs = Date.now() - started;
    const vacuumStarted = Date.now();
    for (const table of VACUUMED) await db.pool.query(`VACUUM (ANALYZE) ${table}`);
    const vacuumMs = Date.now() - vacuumStarted;
    await writeMarker(db, { ...marker, state: 'complete', finishedAt: new Date().toISOString() });
    const databaseBytes = Number((await db.pool.query<{ n: string }>('SELECT pg_database_size(current_database()) AS n')).rows[0]!.n);
    const result: FillResult = { ...totals, writeMs, vacuumMs, databaseBytes };
    log({ event: 'synthetic.fill.finished', ...result });
    return result;
  } finally {
    await db.close();
  }
}

export function fillOptionsFrom(args: string[]): Omit<FillOptions, 'log' | 'originals'> & { originals: boolean } {
  const value = (name: string, fallback: string) => {
    const at = args.indexOf(name);
    if (at === -1) return fallback;
    const v = args[at + 1];
    if (v === undefined || v.startsWith('--')) throw new Error(`${name} needs a value`);
    return v;
  };
  for (const arg of args) {
    if (arg.startsWith('--') && !['--sources', '--mb', '--seed', '--workers', '--originals'].includes(arg)) throw new Error(`Unknown option ${arg}`);
  }
  const seed = value('--seed', 'poii');
  if (!/^[\w.-]{1,64}$/.test(seed)) throw new Error('--seed takes 1 to 64 letters, digits, dots, dashes or underscores');
  return {
    sources: Number(value('--sources', '200')), mb: Number(value('--mb', '100')), seed, workers: Number(value('--workers', '3')),
    originals: args.includes('--originals'),
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const databaseUrl = process.env.DATABASE_URL;
    if (!databaseUrl) throw new Error('Missing DATABASE_URL');
    const { originals, ...options } = fillOptionsFrom(process.argv.slice(2));
    const storageDir = process.env.POII_STORAGE_LOCAL_DIR;
    if (originals && !storageDir) throw new Error('--originals needs POII_STORAGE_LOCAL_DIR: the storage folder the API and the backup runner read');
    await fillSyntheticWorkspace(databaseUrl, {
      ...options, ...(originals ? { originals: new LocalFsStorage(storageDir!) } : {}), log: event => console.info(JSON.stringify(event)),
    });
  } catch (error) {
    console.error(JSON.stringify({ event: 'synthetic.fill.error', error: error instanceof Error ? error.message : String(error) }));
    process.exitCode = 1;
  }
}
