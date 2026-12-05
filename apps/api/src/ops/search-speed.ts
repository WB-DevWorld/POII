// ADR-0015 targets, search speed (p95 ≤ 500 ms with 2,000 sources and 1 GB of text): times a fixed, seeded set of
// searches through the real HTTP API against a synthetic workspace (ops/synthetic-workspace.ts). Never runs in CI at
// size; docs/runbooks/search-speed.md.
//
//   DATABASE_URL=… pnpm --filter @poii/api search:speed [--port 4979] [--rounds 5] [--explain 3] [--rank-limit N] [--out report.json]
//   node dist/ops/search-speed.js … (in the API image)
//
// It starts its own API in this process (local-owner identity, AI off, no background jobs) on 127.0.0.1:<port>
// against DATABASE_URL, and refuses a database without a complete synthetic marker, so it never runs against a real
// workspace. Every query runs once to warm up (not counted), then `rounds` times in a seeded order, one at a time;
// each time is from sending GET /v1/search to having read the whole answer. Reports p50, p95 and max over every
// counted request, per group, and the slowest queries; with --explain N, EXPLAIN (ANALYZE, BUFFERS) of the exact SQL
// of the N slowest (search.service.ts exports it). --rank-limit sets the API's POII_SEARCH_RANK_LIMIT for the run (default:
// the API's own default), to compare limits. Never prints the database address.
import 'reflect-metadata';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, platform, tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NestFactory } from '@nestjs/core';
import { AI_CONTEXT_HEADER, type SearchResponse } from '@poii/contracts';
import { sql } from 'drizzle-orm';
import { configureHttpApp, createApp } from '../app.module.js';
import { config } from '../config.js';
import { createDb, type Db } from '../db/client.js';
import { recordHitsQuery, SEARCH_PLANNER_SETTINGS, sourceHitsQuery } from '../modules/search/search.service.js';
import {
  CODE_IDENTIFIERS, COMMON_WORDS, ownCodeName, PHRASES, seededRng, sharedCodeName, sharedCodeNameCount, TOPICS, type Rng,
} from './synthetic-text.js';
import { readMarker } from './synthetic-workspace.js';

/** The ADR-0015 target. */
export const TARGET_P95_MS = 500;

export interface SpeedQuery {
  /** Unique within the set, e.g. "common-1". */
  name: string;
  group: 'common' | 'common-pair' | 'topic' | 'shared-name' | 'rare-name' | 'phrase' | 'common-phrase' | 'or' | 'exclude' | 'code' | 'question' | 'no-match';
  q: string;
  limit: number;
  /** Sent with the AI-context header: never-send sources and records are not searched. */
  ai: boolean;
  /** 'some': must find at least one source; 'none': must find nothing; 'any': either. */
  expect: 'some' | 'none' | 'any';
}

function draw<T>(rand: Rng, items: readonly T[], count: number): T[] {
  const pool = items.slice();
  const out: T[] = [];
  while (out.length < count && pool.length) out.push(pool.splice(Math.floor(rand() * pool.length), 1)[0]!);
  return out;
}

/**
 * The queries of a run, from the synthetic workspace's seed and size. Mostly at limit 50 (the web search page);
 * a few at 20 (the MCP tool and the links panel) and 30 (find in the reading view), and a few with the AI-context
 * header. The search API has no folder, label or kind filter, so none is measured.
 */
export function speedQueries(seed: string, sources: number): SpeedQuery[] {
  const rand = seededRng(`${seed}:queries`);
  const common = draw(rand, COMMON_WORDS.slice(0, 20), 8);
  const topicWords = draw(rand, TOPICS.flatMap(t => t.words.filter(w => w.length > 4)), 6);
  const phrases = draw(rand, PHRASES, 5);
  const rare = draw(rand, Array.from({ length: sources }, (_, i) => i), Math.min(5, sources));
  const shared = draw(rand, Array.from({ length: sharedCodeNameCount(sources) }, (_, i) => i), 3);
  const code = draw(rand, CODE_IDENTIFIERS, 2);
  const queries: Array<Omit<SpeedQuery, 'name' | 'limit' | 'ai'> & Partial<Pick<SpeedQuery, 'limit' | 'ai'>>> = [
    ...common.slice(0, 6).map(q => ({ group: 'common' as const, q, expect: 'some' as const })),
    { group: 'common-pair', q: `${common[0]} ${common[1]}`, expect: 'any' },
    { group: 'common-pair', q: `${common[2]} ${common[3]}`, expect: 'any' },
    { group: 'common-pair', q: `${common[4]} ${common[5]} ${common[6]}`, expect: 'any' },
    ...topicWords.slice(0, 4).map(q => ({ group: 'topic' as const, q, expect: 'some' as const })),
    ...shared.map(k => ({ group: 'shared-name' as const, q: sharedCodeName(k), expect: 'any' as const })),
    ...rare.map(i => ({ group: 'rare-name' as const, q: ownCodeName(i), expect: 'some' as const })),
    ...phrases.slice(0, 4).map(p => ({ group: 'phrase' as const, q: `"${p}"`, expect: 'any' as const })),
    { group: 'common-phrase', q: `"${common[6]} ${common[7]}"`, expect: 'any' },
    { group: 'or', q: `${common[0]} or ${topicWords[4]}`, expect: 'some' },
    { group: 'or', q: `${topicWords[5]} or ${ownCodeName(rare[0] ?? 0)}`, expect: 'some' },
    { group: 'exclude', q: `${common[1]} -${common[2]}`, expect: 'any' },
    { group: 'exclude', q: `${topicWords[0]} -${common[3]}`, expect: 'any' },
    ...code.map(q => ({ group: 'code' as const, q, expect: 'any' as const })),
    { group: 'question', q: `when is the ${phrases[4]} for the ${topicWords[1]}`, expect: 'any' },
    { group: 'no-match', q: ownCodeName(sources + 10_000), expect: 'none' },
    { group: 'no-match', q: `${ownCodeName(sources + 10_001)} ${common[0]}`, expect: 'none' },
    // Other callers' limits, and the AI-context header.
    { group: 'common', q: common[0]!, limit: 20, expect: 'some' },
    { group: 'topic', q: topicWords[0]!, limit: 30, expect: 'some' },
    { group: 'rare-name', q: ownCodeName(rare[0] ?? 0), limit: 20, expect: 'some' },
    { group: 'common', q: common[0]!, ai: true, expect: 'some' },
    { group: 'topic', q: topicWords[0]!, ai: true, expect: 'any' },
    { group: 'phrase', q: `"${phrases[0]}"`, ai: true, expect: 'any' },
  ];
  const counts = new Map<string, number>();
  return queries.map(query => {
    const n = (counts.get(query.group) ?? 0) + 1;
    counts.set(query.group, n);
    return { limit: 50, ai: false, ...query, name: `${query.group}-${n}` };
  });
}

/** Nearest-rank percentile of ascending `sorted`; p in (0, 100]. */
export function percentile(sorted: readonly number[], p: number): number {
  if (!sorted.length) return Number.NaN;
  return sorted[Math.min(sorted.length, Math.max(1, Math.ceil((p / 100) * sorted.length))) - 1]!;
}

export interface Distribution { count: number; p50: number; p95: number; max: number }

export function distribution(values: readonly number[]): Distribution {
  const sorted = [...values].sort((a, b) => a - b);
  const round = (n: number) => Math.round(n * 10) / 10;
  return { count: sorted.length, p50: round(percentile(sorted, 50)), p95: round(percentile(sorted, 95)), max: round(sorted[sorted.length - 1] ?? Number.NaN) };
}

export interface QueryResult extends SpeedQuery {
  times: number[];
  timing: Distribution;
  sourceHits: number;
  recordHits: number;
  /** The answer said the list was cut: more passages or records matched than the rank limit. */
  truncated: boolean;
  /** Passages and sources (current revisions or not) whose tsvector matches, counted once after timing. */
  matchingPassages: number | null;
  matchingSources: number | null;
  plans?: { sources: string; records: string };
}

export interface SpeedReport {
  target: { p95Ms: number; met: boolean };
  overall: Distribution;
  groups: Record<string, Distribution>;
  slowest: Array<Pick<QueryResult, 'name' | 'q' | 'limit' | 'ai' | 'timing' | 'matchingPassages' | 'matchingSources' | 'truncated'>>;
  queries: QueryResult[];
  workspace: { seed: string; sources: number; requestedMb: number; revisions: number; passages: number; records: number; currentTextBytes: number; databaseBytes: number };
  context: Record<string, string | number>;
  rounds: number;
  /** Requests sent again after a network error; the time counted is the second attempt's. */
  retries: number;
  failures: string[];
}

export interface SpeedOptions {
  port: number;
  rounds: number;
  /** EXPLAIN (ANALYZE, BUFFERS) the N slowest queries. */
  explain: number;
  /** The API's POII_SEARCH_RANK_LIMIT for this run; undefined: its default. */
  rankLimit?: number;
  log?: (line: string) => void;
}

async function scalar(db: Db, text: string): Promise<string> {
  const row = (await db.pool.query(text)).rows[0] as Record<string, unknown> | undefined;
  return String(Object.values(row ?? {})[0] ?? '');
}

export async function measureSearchSpeed(databaseUrl: string, options: SpeedOptions): Promise<SpeedReport> {
  const { port, rounds, explain, rankLimit, log = () => undefined } = options;
  if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new Error('--port takes a port number');
  if (!Number.isInteger(rounds) || rounds < 1 || rounds > 100) throw new Error('--rounds takes a whole number from 1 to 100');
  if (rankLimit !== undefined && (!Number.isInteger(rankLimit) || rankLimit < 1)) throw new Error('--rank-limit takes a whole number of at least 1');
  const db = createDb(databaseUrl, 2);
  const storageDir = mkdtempSync(join(tmpdir(), 'poii-search-speed-'));
  let close = async () => undefined as void;
  try {
    const marker = await readMarker(db);
    if (!marker || marker.state !== 'complete') {
      throw new Error('This database has no complete synthetic workspace: measure only a database filled by synthetic-workspace');
    }
    // Only these settings: the local-owner identity, AI off, nothing sent anywhere, whatever this process's environment holds.
    const settings = config({
      DATABASE_URL: databaseUrl, GIT_SHA: 'search-speed', PORT: String(port), POII_STORAGE_LOCAL_DIR: storageDir, WEB_BASE_URL: 'http://localhost:3000',
      ...(rankLimit === undefined ? {} : { POII_SEARCH_RANK_LIMIT: String(rankLimit) }),
    });
    const { module, ports, shutdown } = createApp(settings);
    const app = await NestFactory.create(module, { logger: false, bodyParser: false });
    configureHttpApp(app, ports);
    await app.listen(port, '127.0.0.1');
    close = async () => { await app.close(); await shutdown(); };
    const base = (await app.getUrl()).replace('[::1]', '127.0.0.1').replace('localhost', '127.0.0.1');

    const queries = speedQueries(marker.seed, marker.sources);
    const failures: string[] = [];
    let retries = 0;
    const run = async (query: SpeedQuery): Promise<{ ms: number; body: SearchResponse | null }> => {
      const url = `${base}/v1/search?${new URLSearchParams({ q: query.q, limit: String(query.limit) })}`;
      const headers = { accept: 'application/json', ...(query.ai ? { [AI_CONTEXT_HEADER]: '1' } : {}) };
      let started = performance.now();
      let response: Response;
      try {
        response = await fetch(url, { headers });
      } catch {
        // A kept-alive connection the server had just closed (seen once on a loaded machine): time a new attempt instead.
        retries++;
        started = performance.now();
        response = await fetch(url, { headers });
      }
      const text = await response.text();
      const ms = performance.now() - started;
      if (response.status !== 200) {
        failures.push(`${query.name}: HTTP ${response.status}`);
        return { ms, body: null };
      }
      return { ms, body: JSON.parse(text) as SearchResponse };
    };

    log(`warm-up: ${queries.length} queries`);
    const results = new Map<string, QueryResult>();
    for (const query of queries) {
      const { body } = await run(query);
      const sourceHits = body?.hits.filter(h => h.type === 'source').length ?? 0;
      const recordHits = body?.hits.filter(h => h.type === 'record').length ?? 0;
      if (query.expect === 'some' && !sourceHits) failures.push(`${query.name} (${query.q}): expected a source, found none`);
      if (query.expect === 'none' && (sourceHits || recordHits)) failures.push(`${query.name} (${query.q}): expected nothing, found ${sourceHits + recordHits}`);
      results.set(query.name, {
        ...query, times: [], timing: distribution([]), sourceHits, recordHits, truncated: body?.truncated === true,
        matchingPassages: null, matchingSources: null,
      });
    }
    for (let round = 0; round < rounds; round++) {
      const order = seededRng(`${marker.seed}:round:${round}`);
      const shuffled = queries.map(q => ({ q, k: order() })).sort((a, b) => a.k - b.k).map(x => x.q);
      for (const query of shuffled) results.get(query.name)!.times.push((await run(query)).ms);
      log(`round ${round + 1} of ${rounds} done`);
    }
    for (const result of results.values()) result.timing = distribution(result.times);

    // How much each query matches, for reading the times (not timed).
    for (const result of results.values()) {
      const counted = (await db.orm.execute<{ passages: string; sources: string }>(sql`
        SELECT count(*) AS passages, count(DISTINCT source_id) AS sources FROM source_passage
        WHERE search_vector @@ websearch_to_tsquery('english', ${result.q})`)).rows[0];
      result.matchingPassages = Number(counted?.passages ?? 0);
      result.matchingSources = Number(counted?.sources ?? 0);
    }

    const all = [...results.values()];
    const slowest = [...all].sort((a, b) => b.timing.p50 - a.timing.p50);
    if (explain > 0) {
      const ws = await scalar(db, 'SELECT id FROM workspace ORDER BY created_at, id LIMIT 1');
      for (const result of slowest.slice(0, explain)) {
        // In a transaction with the planner settings the API uses for these queries.
        const plan = (query: ReturnType<typeof sourceHitsQuery>) => db.orm.transaction(async tx => {
          for (const setting of SEARCH_PLANNER_SETTINGS) await tx.execute(setting);
          return (await tx.execute<{ 'QUERY PLAN': string }>(sql`EXPLAIN (ANALYZE, BUFFERS) ${query}`)).rows.map(r => r['QUERY PLAN']).join('\n');
        });
        const rankLimitUsed = settings.search.rankLimit;
        result.plans = {
          sources: await plan(sourceHitsQuery(ws, result.q, result.limit, result.ai, rankLimitUsed)),
          records: await plan(recordHitsQuery(ws, result.q, result.limit, result.ai, rankLimitUsed)),
        };
      }
    }

    const groups: Record<string, number[]> = {};
    for (const result of all) (groups[result.group] ??= []).push(...result.times);
    const overall = distribution(all.flatMap(r => r.times));
    const count = async (table: string) => Number(await scalar(db, `SELECT count(*) FROM ${table}`));
    const report: SpeedReport = {
      target: { p95Ms: TARGET_P95_MS, met: overall.p95 <= TARGET_P95_MS && !failures.length },
      overall,
      groups: Object.fromEntries(Object.entries(groups).map(([group, times]) => [group, distribution(times)])),
      slowest: slowest.slice(0, 10).map(r => ({
        name: r.name, q: r.q, limit: r.limit, ai: r.ai, timing: r.timing, matchingPassages: r.matchingPassages, matchingSources: r.matchingSources,
        truncated: r.truncated,
      })),
      queries: all,
      workspace: {
        seed: marker.seed, sources: await count('source'), requestedMb: marker.mb, revisions: await count('source_revision'),
        passages: await count('source_passage'), records: await count('record'),
        currentTextBytes: Number(await scalar(db, `SELECT coalesce(sum(r.byte_length), 0) FROM source_revision r
          WHERE NOT EXISTS (SELECT 1 FROM source_revision n WHERE n.source_id = r.source_id AND n.revision_no > r.revision_no)`)),
        databaseBytes: Number(await scalar(db, 'SELECT pg_database_size(current_database())')),
      },
      context: {
        searchRankLimit: settings.search.rankLimit,
        postgres: await scalar(db, 'SHOW server_version'),
        sharedBuffers: await scalar(db, 'SHOW shared_buffers'),
        workMem: await scalar(db, 'SHOW work_mem'),
        effectiveCacheSize: await scalar(db, 'SHOW effective_cache_size'),
        maxParallelWorkersPerGather: await scalar(db, 'SHOW max_parallel_workers_per_gather'),
        jit: await scalar(db, 'SHOW jit'),
        node: process.version,
        platform: platform(),
        logicalCpus: cpus().length,
        memoryGb: Math.round(totalmem() / 1e9),
      },
      rounds,
      retries,
      failures,
    };
    return report;
  } finally {
    await close();
    await db.close();
    rmSync(storageDir, { recursive: true, force: true });
  }
}

/** A plain-text summary of a report. */
export function formatReport(report: SpeedReport): string {
  const ms = (d: Distribution) => `p50 ${d.p50} ms, p95 ${d.p95} ms, max ${d.max} ms (${d.count} requests)`;
  const w = report.workspace;
  const lines = [
    `Workspace: ${w.sources} sources, ${w.revisions} revisions, ${w.passages} passages, ${w.records} records, `
      + `${(w.currentTextBytes / 1e6).toFixed(1)} MB current text, database ${(w.databaseBytes / 1e9).toFixed(2)} GB (seed ${w.seed})`,
    `Context: ${Object.entries(report.context).map(([k, v]) => `${k} ${v}`).join(', ')}`,
    `Overall: ${ms(report.overall)}; target p95 ≤ ${report.target.p95Ms} ms: ${report.target.met ? 'MET' : 'MISSED'}`
      + `${report.retries ? ` (${report.retries} requests sent again after a network error)` : ''}`,
    'By group:',
    ...Object.entries(report.groups).map(([group, d]) => `  ${group.padEnd(14)} ${ms(d)}`),
    'Slowest (by median):',
    ...report.slowest.map(s => `  ${s.name.padEnd(16)} p50 ${s.timing.p50} ms, max ${s.timing.max} ms, ${s.matchingPassages} passages in ${s.matchingSources} sources`
      + `${s.truncated ? ' (cut)' : ''}: q=${JSON.stringify(s.q)} limit=${s.limit}${s.ai ? ' ai' : ''}`),
    ...(report.failures.length ? ['Failures:', ...report.failures.map(f => `  ${f}`)] : []),
  ];
  return lines.join('\n');
}

export function speedOptionsFrom(args: string[]): Omit<SpeedOptions, 'log'> & { out: string | null } {
  const value = (name: string, fallback: string) => {
    const at = args.indexOf(name);
    if (at === -1) return fallback;
    const v = args[at + 1];
    if (v === undefined || v.startsWith('--')) throw new Error(`${name} needs a value`);
    return v;
  };
  for (const arg of args) {
    if (arg.startsWith('--') && !['--port', '--rounds', '--explain', '--rank-limit', '--out'].includes(arg)) throw new Error(`Unknown option ${arg}`);
  }
  const rankLimit = value('--rank-limit', '');
  return {
    port: Number(value('--port', '4979')), rounds: Number(value('--rounds', '5')), explain: Number(value('--explain', '3')),
    ...(rankLimit ? { rankLimit: Number(rankLimit) } : {}), out: value('--out', '') || null,
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const databaseUrl = process.env.DATABASE_URL;
    if (!databaseUrl) throw new Error('Missing DATABASE_URL');
    const { out, ...options } = speedOptionsFrom(process.argv.slice(2));
    const report = await measureSearchSpeed(databaseUrl, { ...options, log: line => console.info(line) });
    if (out) writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
    console.info(formatReport(report));
    for (const result of report.queries) {
      if (result.plans) console.info(`\nEXPLAIN ${result.name} q=${JSON.stringify(result.q)}\n${result.plans.sources}`);
    }
    process.exitCode = report.failures.length ? 1 : 0;
  } catch (error) {
    const cause = error instanceof Error && error.cause instanceof Error ? error.cause.message : undefined;
    console.error(JSON.stringify({ event: 'search.speed.error', error: error instanceof Error ? error.message : String(error), cause }));
    process.exitCode = 1;
  }
}
