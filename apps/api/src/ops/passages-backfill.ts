// ADR-0015 §8: indexes every revision stored before passages existed (its passages and normalised hash), the same
// backfill the API starts in the background. `pnpm --filter @poii/api passages:backfill` locally,
// `node dist/ops/passages-backfill.js` in the image. Reads DATABASE_URL only. Idempotent: an indexed revision is never
// touched again, so running it twice, or while the API runs its own, is safe. Prints one JSON line per batch and a
// summary; exits 1 when a revision failed (it stays unindexed for the next run).
//
//   passages-backfill [--batch-size N]
import { fileURLToPath } from 'node:url';
import { createDb } from '../db/client.js';
import { BACKFILL_BATCH_SIZE, backfillPassages, type BackfillResult } from '../modules/sources/passages.js';

export function batchSizeFrom(args: string[]): number {
  const at = args.indexOf('--batch-size');
  if (at === -1) return BACKFILL_BATCH_SIZE;
  const value = Number(args[at + 1]);
  if (!Number.isInteger(value) || value < 1 || value > 10_000) throw new Error('--batch-size takes a whole number from 1 to 10000');
  return value;
}

export async function main(
  env: NodeJS.ProcessEnv = process.env, args: string[] = process.argv.slice(2),
  log = (event: Record<string, unknown>) => console.info(JSON.stringify(event)),
): Promise<BackfillResult> {
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) throw new Error('Missing DATABASE_URL');
  const batchSize = batchSizeFrom(args);
  const db = createDb(databaseUrl, 2);
  const startedAt = Date.now();
  try {
    log({ event: 'passages.backfill.started', batchSize });
    const result = await backfillPassages(db.orm, { batchSize, log });
    log({ event: 'passages.backfill.finished', ...result, ms: Date.now() - startedAt });
    return result;
  } finally {
    await db.close();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const result = await main();
    process.exitCode = result.failed ? 1 : 0;
  } catch (error) {
    console.error(JSON.stringify({ event: 'passages.backfill.error', error: error instanceof Error ? error.message : String(error) }));
    process.exitCode = 1;
  }
}
