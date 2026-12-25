// `GET /v1/decisions/current`, Home and the pages that show some of the current decisions stay small, and ask the
// database the same number of questions, however many decisions there are (owner's page budget: 150 KB). A page of the
// list says how many there are and where the next one starts, and walking the pages gives every decision once. The
// answers are those of the plain walk, link by link, kept here as the reference. Through the real HTTP API on a fresh,
// migrated database; the decisions are inserted directly, so that a thousand of them take seconds.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import {
  AI_CONTEXT_HEADER, CurrentDecision, HomeResponse, NEXT_CURSOR_HEADER, PicturePageResponse, ProjectPageResponse, ReaderContextResponse,
  RecordDetail, RecordPageResponse, TOTAL_HEADER, type ReplacedByEntry,
} from '@poii/contracts';
import { createPoiiServer } from '@poii/mcp-tools';
import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { eq, inArray, sql } from 'drizzle-orm';
import pg from 'pg';
import { newId, sha256Hex } from '../src/common/util.js';
import { approval, record, recordEvidence, recordVersion, source, sourceProject, sourceRevision } from '../src/db/schema/index.js';
import { replacedByOf } from '../src/modules/sources/reader.controller.js';
import { CHAIN_SHOWN } from '../src/modules/views/chains.js';
import { currentDecisionsOf, currentRecordRows, DECISIONS_PAGE_BYTES } from '../src/modules/views/views.service.js';
import { client, createFreshDatabase, skipIntegration, startApi, type Client, type TestApi } from './helpers.js';

const PAGE_BUDGET = 150 * 1024;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** Three days ago: the changes are among those Home and the pictures show. */
const START = Math.floor(Date.now() / MINUTE) * MINUTE - 3 * DAY;
const LONG_AGO = START - 60 * DAY;

interface Plan {
  title: string;
  at: number;
  /** The record it supersedes, and the one its approval names. */
  supersedes?: string;
  names?: string;
  state?: 'confirmed' | 'candidate' | 'rejected';
  approved?: boolean;
  kind?: 'decision' | 'requirement';
  observed?: number;
  source?: string;
}

describe('small lists however many decisions there are (integration, fresh database)', { skip: skipIntegration }, () => {
  let db: { url: string; drop: () => Promise<void> } | undefined;
  let api: TestApi;
  let c: Client;
  let workspaceId: string;
  let actorId: string;
  let statements = 0;
  const realQuery = pg.Client.prototype.query;

  before(async () => {
    db = await createFreshDatabase();
    api = await startApi(db.url);
    c = client(api.base);
    workspaceId = (await ok(c.get('/v1/me'))).workspace.id;
    actorId = (await ok<Array<{ id: string; kind: string }>>(c.get('/v1/actors'))).find(a => a.kind === 'person')!.id;
    pg.Client.prototype.query = function counted(this: pg.Client, ...args: unknown[]) {
      statements++;
      return (realQuery as (...a: unknown[]) => unknown).apply(this, args);
    } as typeof pg.Client.prototype.query;
  });

  after(async () => {
    pg.Client.prototype.query = realQuery;
    await api?.close();
    await db?.drop();
  });

  async function ok<T = any>(reply: Promise<{ status: number; body: T }>, status = 200): Promise<T> {
    const r = await reply;
    assert.equal(r.status, status, JSON.stringify(r.body).slice(0, 500));
    return r.body;
  }

  const TEXT = `What was said about the depot, the crane and who pays for them. ${'The words around it go on for a while. '.repeat(6)}`;

  async function addSources(n: number, projectId?: string): Promise<string[]> {
    const ids = Array.from({ length: n }, () => newId());
    await api.db.orm.insert(source).values(ids.map((id, i) => ({ id, workspaceId, title: `Notes of meeting ${i} ${id.slice(-6)}`, kind: 'paste' as const, createdByActorId: actorId, createdAt: new Date(START) })));
    await api.db.orm.insert(sourceRevision).values(ids.map(id => {
      const contentText = `${TEXT}\n${id}`;
      return { id: newId(), sourceId: id, revisionNo: 1, contentText, contentSha256: sha256Hex(contentText), byteLength: contentText.length, lineCount: 2, createdByActorId: actorId, createdAt: new Date(START) };
    }));
    if (projectId) await api.db.orm.insert(sourceProject).values(ids.map(sourceId => ({ workspaceId, sourceId, projectId, isHome: true, filedByActorId: actorId })));
    return ids;
  }

  /** Inserts records as confirming them would leave them: the row, its passage, its approval and its history. */
  async function insert(plans: Array<Plan & { id: string }>): Promise<void> {
    const sources = [...new Set(plans.map(p => p.source).filter((s): s is string => !!s))];
    const revisions = new Map((sources.length ? await api.db.orm.select({ id: sourceRevision.id, sourceId: sourceRevision.sourceId }).from(sourceRevision).where(inArray(sourceRevision.sourceId, sources)) : [])
      .map(r => [r.sourceId, r.id]));
    for (let i = 0; i < plans.length; i += 200) {
      const part = plans.slice(i, i + 200);
      const rows = await api.db.orm.insert(record).values(part.map(p => ({
        id: p.id, workspaceId, kind: p.kind ?? 'decision' as const, title: p.title, reviewState: p.state ?? 'confirmed' as const, lifecycleStatus: 'decided' as const,
        statedByActorId: actorId, statedRole: 'owner' as const, statementMode: 'quoted' as const, recordedAt: new Date(p.at), createdByActorId: actorId, updatedAt: new Date(p.at),
        observedAt: p.observed ? new Date(p.observed) : null, observedAtStatus: p.observed ? 'known' as const : 'not_applicable' as const,
        supersedesRecordId: p.supersedes ?? null,
      }))).returning();
      const quoted = part.filter(p => p.source);
      if (quoted.length) {
        await api.db.orm.insert(recordEvidence).values(quoted.map(p => ({
          id: newId(), recordId: p.id, sourceId: p.source!, originalSourceId: p.source!, revisionId: revisions.get(p.source!)!, createdAt: new Date(p.at),
          locator: { revisionId: revisions.get(p.source!)!, startChar: 0, endChar: 180, excerpt: TEXT.slice(0, 180), excerptSha256: sha256Hex(TEXT.slice(0, 180)), startLine: 1, endLine: 1 },
        })));
      }
      const approved = part.filter(p => p.approved ?? (p.state ?? 'confirmed') === 'confirmed');
      if (approved.length) {
        await api.db.orm.insert(approval).values(approved.map(p => ({
          id: newId(), recordId: p.id, approvedByActorId: actorId, authority: 'owner' as const, approvedAt: new Date(p.at + MINUTE), antecedentRecordId: p.names ?? null,
        })));
      }
      await api.db.orm.insert(recordVersion).values(rows.map(({ searchVector: _v, ...row }) => ({
        id: newId(), recordId: row.id, versionNo: 1, changeKind: 'confirm' as const, changedByActorId: actorId, changedAt: new Date(row.recordedAt.getTime() + MINUTE),
        snapshot: JSON.parse(JSON.stringify(row)) as Record<string, unknown>,
      })));
    }
  }

  /** `n` decisions, five of every twelve replacing the one before: every other time by its approval alone. */
  function manyDecisions(n: number, from: number, sources: string[]): Array<Plan & { id: string }> {
    const out: Array<Plan & { id: string }> = [];
    for (let i = 0; i < n; i++) {
      const replaces = i % 12 >= 7 ? out[i - 1]!.id : undefined;
      out.push({
        id: newId(), title: `Decision ${from + i}: the depot moves to the harbour and the crane is paid by the port`, at: START + (from + i) * MINUTE,
        source: sources[(from + i) % sources.length], observed: i % 5 === 0 ? LONG_AGO : undefined,
        ...(replaces ? (i % 2 ? { supersedes: replaces } : { names: replaces }) : {}),
      });
    }
    return out;
  }

  /** The records a decision replaced and which count now, link by link: the rule the batched reads must keep. */
  async function reference() {
    const rows = await api.db.orm.select().from(record).where(eq(record.workspaceId, workspaceId));
    const approvals = await api.db.orm.select().from(approval);
    const byId = new Map(rows.map(r => [r.id, r]));
    const latest = (id: string) => approvals.filter(a => a.recordId === id).sort((a, b) => a.approvedAt.getTime() - b.approvedAt.getTime() || (a.id < b.id ? -1 : 1)).at(-1);
    const isReplaced = (id: string) => rows.some(r => r.reviewState === 'confirmed' && r.supersedesRecordId === id)
      || approvals.some(a => a.antecedentRecordId === id && a.recordId !== id && byId.get(a.recordId)?.reviewState === 'confirmed');
    const current = rows.filter(r => r.kind === 'decision' && r.reviewState === 'confirmed' && latest(r.id) && !isReplaced(r.id))
      .sort((a, b) => b.recordedAt.getTime() - a.recordedAt.getTime() || (a.id < b.id ? 1 : -1));
    const chainOf = (id: string) => {
      const chain: Array<{ id: string; title: string; approvedAt: string | null }> = [];
      const seen = new Set([id]);
      for (let next = byId.get(id)!.supersedesRecordId ?? latest(id)?.antecedentRecordId ?? null; next && !seen.has(next);) {
        seen.add(next);
        const row = byId.get(next)!;
        const given = latest(next);
        chain.push({ id: row.id, title: row.title, approvedAt: given?.approvedAt.toISOString() ?? null });
        next = row.supersedesRecordId ?? given?.antecedentRecordId ?? null;
      }
      return chain;
    };
    return { current: current.map(r => r.id), chainOf };
  }

  async function walk(query: string, headers?: Record<string, string>) {
    const items: any[] = [];
    const sizes: number[] = [];
    for (let cursor: string | null = ''; cursor !== null;) {
      const r: { status: number; body: any[]; headers: Headers } = await c.get(`/v1/decisions/current?${query}${cursor ? `&cursor=${cursor}` : ''}`, headers);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      sizes.push(r.body.length);
      assert.ok(Buffer.byteLength(JSON.stringify(r.body)) <= PAGE_BUDGET);
      items.push(...r.body);
      cursor = r.headers.get(NEXT_CURSOR_HEADER);
      assert.equal(Number(r.headers.get(TOTAL_HEADER)) >= items.length, true);
      if (cursor === null) assert.equal(Number(r.headers.get(TOTAL_HEADER)), items.length, 'the last page completes the total');
    }
    return { items, sizes };
  }

  const varied: Record<string, string> = {};

  test('a small varied set: the same answers as the plain walk, link by link', async () => {
    const [quoted, elsewhere] = await addSources(2) as [string, string];
    const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm', 'round1', 'round2', 'after', 'req'];
    for (const n of names) varied[n] = newId();
    const v = varied as Record<string, string>;
    const plan = (id: string, at: number, more: Partial<Plan> = {}) => ({ id: v[id]!, title: `Varied ${id}`, at: START - DAY + at * MINUTE, source: quoted, ...more });
    await insert([
      plan('a', 1), plan('b', 2, { supersedes: v.a }), plan('c', 3, { names: v.b }), // superseded, then named by an approval
      plan('d', 4), plan('e', 5), plan('f', 6, { supersedes: v.d, names: v.e }), // follows one, and its approval names another
      plan('g', 7), plan('h', 8, { supersedes: v.g, state: 'candidate' }), // a suggestion replaces nothing
      plan('i', 9), plan('j', 9, { names: v.i }), plan('k', 9, { names: v.i }), // two that replaced the same one, at the same moment
      plan('l', 10, { approved: false }), plan('m', 11, { names: v.m, source: elsewhere }), // no approval; names itself
      // Two that name each other, and a decision after them.
      plan('round1', 12), plan('round2', 13, { supersedes: v.round1 }), plan('after', 14, { supersedes: v.round2 }),
      plan('req', 15, { kind: 'requirement', supersedes: v.m, state: 'candidate' }),
    ]);
    await api.db.orm.update(record).set({ supersedesRecordId: v.round2 }).where(eq(record.id, v.round1!));

    const expected = await reference();
    const got = (await walk('limit=100')).items.map(d => CurrentDecision.parse(d));
    assert.deepEqual(got.map(d => d.record.id), expected.current);
    for (const d of got) {
      assert.deepEqual(d.replaced, expected.chainOf(d.record.id), d.record.title);
      assert.equal(d.replacedMore, undefined);
    }
    assert.deepEqual(got.find(d => d.record.id === v.after)!.replaced.map(r => r.id), [v.round2, v.round1], 'links that form a circle end');
    assert.deepEqual((await walk('limit=3')).items, got, 'pages of three give the same list');
    assert.deepEqual(await currentDecisionsOf(api.db.orm, workspaceId), got, 'and so does the read that takes them all');

    // What a decision in force replaced, for one record, for a source and for the pages, as worked out from the whole list.
    const replaced = replacedByOf(got);
    const reader = ReaderContextResponse.parse(await ok(c.get(`/v1/sources/${quoted}/reader`)));
    const sorted = (list: ReplacedByEntry[]) => [...list].sort((a, b) => (a.recordId < b.recordId ? -1 : 1));
    assert.deepEqual(sorted(reader.decisions.replacedBy), sorted(replaced));
    assert.equal(reader.decisions.total, got.length);
    assert.deepEqual(reader.decisions.shown, got.slice(0, 3));
    assert.deepEqual(ReaderContextResponse.parse(await ok(c.get(`/v1/sources/${elsewhere}/reader`))).decisions.replacedBy, [], 'only of the records that quote the source');
    for (const name of names.filter(n => n !== 'req')) {
      const page = RecordPageResponse.parse(await ok(c.get(`/v1/records/${v[name]}/page`)));
      assert.deepEqual(page.decisions!.replacedBy, replaced.find(r => r.recordId === v[name]) ?? null, name);
      assert.deepEqual(page.decisions!.selected, got.find(d => d.record.id === v[name]) ?? null, name);
      if (!page.decisions!.replaceChoices) continue;
      const others = got.filter(d => d.record.id !== v[name]);
      assert.deepEqual(page.decisions!.replaceChoices, { total: others.length, shown: others.slice(0, 5) });
    }
    const found = RecordPageResponse.parse(await ok(c.get(`/v1/records/${v.g}/page?replace=${encodeURIComponent('AFTER vari')}`)));
    assert.deepEqual(found.decisions!.replaceChoices!.shown.map(d => d.record.id), [v.after], 'words are found in the title, in any order and case');
    assert.deepEqual(RecordPageResponse.parse(await ok(c.get(`/v1/records/${v.g}/page?replace=%25`))).decisions!.replaceChoices!.shown, [], 'a % is a letter like any other');

    // As it was before b was replaced: b counts, and the picture says what took its place since.
    const then = new Date(START - DAY + 3.5 * MINUTE).toISOString();
    const past = (await walk(`asOf=${then}&limit=1`)).items;
    assert.deepEqual(past.map(d => d.record.id), [v.b]);
    const picture = PicturePageResponse.parse(await ok(c.get(`/v1/picture/page?since=${new Date(START - 2 * DAY).toISOString()}&asOf=${then}`)));
    assert.deepEqual(picture.decisions, { total: 1, items: past });
    assert.deepEqual(picture.involved, got.filter(d => d.replaced.length && (d.record.id === v.c || picture.changes.some(x => x.changeKind === 'confirm' && x.record.id === d.record.id))));

    for (const cursor of ['nonsense', Buffer.from('2026-01-01 x').toString('base64url')]) {
      const refused = await c.get(`/v1/decisions/current?cursor=${cursor}`);
      assert.equal(refused.status, 400);
      assert.equal(refused.body.error, 'validation_failed');
    }
    assert.equal((await c.get('/v1/decisions/current?limit=101')).status, 400);
  });

  test('each page stays within 150 KB and asks as many questions at 50 decisions as at 1,200', async () => {
    const project = (await ok(c.post('/v1/projects', { name: 'Harbour' }), 201)).id as string;
    const sources = await addSources(40, project);
    const first = manyDecisions(60, 0, sources);
    await insert(first);
    const replacing = first.find(p => p.supersedes)!.id;
    const asOf = new Date(START + 2 * DAY).toISOString();
    const paths = {
      list: '/v1/decisions/current',
      'list of 100': '/v1/decisions/current?limit=100',
      'list as of a day': `/v1/decisions/current?asOf=${asOf}`,
      'list of a project': `/v1/decisions/current?projectId=${project}`,
      home: '/v1/home',
      picture: `/v1/picture/page?since=${new Date(START).toISOString()}`,
      'picture as of a day': `/v1/picture/page?since=${new Date(START).toISOString()}&asOf=${asOf}`,
      'picture of a project': `/v1/picture/page?since=${new Date(START).toISOString()}&projectId=${project}`,
      'project overview': `/v1/projects/${project}/page?section=overview`,
      'project records': `/v1/projects/${project}/page?section=records`,
      'record page': `/v1/records/${replacing}/page`,
      reader: `/v1/sources/${sources[0]}/reader`,
      'records that count now': '/v1/records?kind=decision&current=true&limit=50',
    };
    const measure = async () => {
      const out: Record<string, { statements: number; kb: number; ms: number }> = {};
      for (const [name, path] of Object.entries(paths)) {
        await c.get(path); // once for the plans and the connections
        statements = 0;
        const from = performance.now();
        const body = await ok(c.get(path));
        const ms = performance.now() - from;
        out[name] = { statements, kb: Math.round(Buffer.byteLength(JSON.stringify(body)) / 102.4) / 10, ms: Math.round(ms) };
      }
      return out;
    };
    const few = await measure();
    await insert(manyDecisions(1140, 60, sources));
    await api.db.orm.execute(sql`ANALYZE`);
    const many = await measure();
    if (process.env.POII_TEST_MEASURE) console.table(many);
    for (const name of Object.keys(paths)) {
      assert.equal(many[name]!.statements, few[name]!.statements, `${name}: ${few[name]!.statements} statements with few, ${many[name]!.statements} with many`);
      assert.ok(many[name]!.kb * 1024 <= PAGE_BUDGET, `${name}: ${many[name]!.kb} KB`);
    }

    const expected = await reference();
    assert.ok(expected.current.length > 600);
    for (const query of ['limit=100', 'limit=37', '']) {
      const { items, sizes } = await walk(query);
      assert.deepEqual(items.map(d => d.record.id), expected.current, `${query}: every decision once, in the same order`);
      if (!query) assert.equal(sizes[0], 50, 'fifty when no limit is named');
    }
    const past = (await walk(`asOf=${asOf}&limit=100`)).items;
    assert.deepEqual(past.map(d => d.record.id), expected.current, 'and as it was on a day');
    const page = ProjectPageResponse.parse(await ok(c.get(`/v1/projects/${project}/page?section=records`)));
    const rest = (await c.get(`/v1/decisions/current?projectId=${project}&limit=100&cursor=${page.decisionsNextCursor}`)).body as CurrentDecision[];
    const ofProject = (await walk(`projectId=${project}&limit=100`)).items;
    assert.equal(page.decisionsTotal, ofProject.length);
    assert.deepEqual([...page.decisions!, ...rest], ofProject.slice(0, page.decisions!.length + rest.length), 'a project\'s page goes on in the list');
    const home = HomeResponse.parse(await ok(c.get('/v1/home')));
    assert.equal(home.decisions.total, expected.current.length);
    const whole = await currentDecisionsOf(api.db.orm, workspaceId) as CurrentDecision[];
    assert.deepEqual(whole.map(d => d.record.id), expected.current, 'a read that must be complete is');
    assert.deepEqual(home.decisions.stale, whole.filter(d => d.staleness.label === 'stale').slice(0, home.decisions.stale.length));
    assert.ok(home.decisions.stale.length > 0);
    assert.equal((await currentRecordRows(api.db.orm, workspaceId, 'decision')).length, expected.current.length + 1, 'batches lose nothing (one has no approval)');
  });

  test('a decision made between two pages repeats and skips nothing; times within one millisecond keep their order', async () => {
    const before = (await walk('limit=100')).items.map(d => d.record.id);
    const page = await c.get<any[]>('/v1/decisions/current?limit=10');
    const [s] = await addSources(1);
    await insert([{ id: newId(), title: 'Made meanwhile', at: Date.now(), source: s }]);
    const next = await c.get<any[]>(`/v1/decisions/current?limit=10&cursor=${page.headers.get(NEXT_CURSOR_HEADER)}`);
    assert.deepEqual([...page.body, ...next.body].map(d => d.record.id), before.slice(0, 20));

    const close = Array.from({ length: 6 }, () => newId());
    await insert(close.map((id, i) => ({ id, title: `Close ${i}`, at: Date.now() + DAY, source: s })));
    for (const [i, id] of close.entries()) {
      await api.db.orm.execute(sql`UPDATE record SET recorded_at = date_trunc('second', now()) + interval '1 day' + ${`${i * 100} microseconds`}::interval WHERE id = ${id}`);
    }
    const met: string[] = [];
    for (let cursor: string | null = null; met.length < close.length;) {
      const r: { body: any[]; headers: Headers } = await c.get(`/v1/decisions/current?limit=1${cursor ? `&cursor=${cursor}` : ''}`);
      met.push(...r.body.map(d => d.record.id));
      cursor = r.headers.get(NEXT_CURSOR_HEADER);
    }
    assert.deepEqual(met, [...close].reverse());
  });

  test('a long chain is cut and says so, in the list and on the record; a complete read has all of it', async () => {
    const [s] = await addSources(1) as [string];
    const ids = Array.from({ length: 500 }, () => newId());
    const at = Date.now() + 3 * DAY;
    await insert(ids.map((id, i) => ({ id, title: `Link ${i}`, at: at + i * 1000, source: s, supersedes: ids[i - 1], observed: LONG_AGO })));
    const head = CurrentDecision.parse((await ok(c.get('/v1/decisions/current?limit=1')))[0]);
    assert.equal(head.record.id, ids.at(-1));
    assert.equal(head.replacedMore, true);
    assert.deepEqual(head.replaced.map(r => r.id), ids.slice(0, -1).reverse().slice(0, CHAIN_SHOWN));
    for (const path of ['/v1/home', '/v1/decisions/current', `/v1/picture/page?since=${new Date(START).toISOString()}`, `/v1/records/${ids[250]}`, `/v1/records/${head.record.id}/page`]) {
      statements = 0;
      const kb = Buffer.byteLength(JSON.stringify(await ok(c.get(path)))) / 1024;
      if (process.env.POII_TEST_MEASURE) console.log(`a chain of 500: ${path.slice(0, 24)} ${statements} statements, ${kb.toFixed(1)} KB`);
      assert.ok(kb * 1024 <= PAGE_BUDGET, `${path}: ${kb} KB`);
      assert.ok(statements < 60, `${path}: ${statements} statements`);
    }
    const oldest = RecordDetail.parse(await ok(c.get(`/v1/records/${ids[0]}`)));
    assert.equal(oldest.supersededByMore, true);
    assert.equal(oldest.supersededBy.length, 100);
    assert.equal(oldest.supersededBy[0]!.id, ids[1]);
    assert.equal(oldest.supersededBy.at(-1)!.id, ids.at(-1), 'the last one named is the one that counts now');
    assert.equal(RecordPageResponse.parse(await ok(c.get(`/v1/records/${ids[0]}/page`))).decisions!.replacedBy!.by.id, ids.at(-1), 'however far back');
    const whole = (await currentDecisionsOf(api.db.orm, workspaceId) as CurrentDecision[]).find(d => d.record.id === head.record.id)!;
    assert.deepEqual(whole.replaced.map(r => r.id), ids.slice(0, -1).reverse());
    // The picture of a day whose decision was replaced long since still says by which.
    const picture = PicturePageResponse.parse(await ok(c.get(`/v1/picture/page?since=${new Date(START).toISOString()}&decisionsLimit=1&asOf=${new Date(at + MINUTE + 500).toISOString()}`)));
    assert.equal(picture.decisions.items[0]!.record.id, ids[0]);
    assert.ok(picture.involved.find(d => d.record.id === ids.at(-1))!.replaced.some(r => r.id === ids[0]));
  });

  test('a page of long decisions ends early, within its size, and the walk still gives them all', async () => {
    const [s] = await addSources(1) as [string];
    const ids = Array.from({ length: 60 }, () => newId());
    const at = Date.now() + 10 * DAY;
    await insert(ids.map((id, i) => ({ id, title: `Long ${i}`, at: at + i * 1000, source: s })));
    await api.db.orm.execute(sql`UPDATE record_evidence SET locator = jsonb_set(locator, '{excerpt}', to_jsonb(repeat('long ', 1200))) WHERE source_id = ${s}`);
    const r = await c.get<any[]>('/v1/decisions/current?limit=50');
    assert.ok(r.body.length < 50 && r.body.length > 1);
    assert.ok(Buffer.byteLength(JSON.stringify(r.body)) <= DECISIONS_PAGE_BYTES + 2);
    assert.ok(r.headers.get(NEXT_CURSOR_HEADER));
    assert.deepEqual((await walk('limit=50')).items.slice(0, 60).map(d => d.record.id), [...ids].reverse());
  });

  test('an assistant is told how many there are, that more follow and how to get them', async () => {
    const server = createPoiiServer({
      get: async (path, query = {}) => {
        const search = new URLSearchParams(Object.entries(query).filter(([, x]) => x !== undefined).map(([k, x]) => [k, String(x)]));
        const r = await c.get(`${path}?${search}`, { [AI_CONTEXT_HEADER]: '1' });
        return { ok: true, status: r.status, body: r.body, withheld: null, total: Number(r.headers.get(TOTAL_HEADER)), nextCursor: r.headers.get(NEXT_CURSOR_HEADER) };
      },
      post: async () => { throw new Error('not used'); },
    });
    const mcp = new McpClient({ name: 'test', version: '1' });
    const [here, there] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(there), mcp.connect(here)]);
    const seen: string[] = [];
    let total = 0;
    for (let cursor: string | undefined, more = true; more;) {
      const reply = await mcp.callTool({ name: 'poii_current_decisions', arguments: { limit: 100, ...(cursor ? { cursor } : {}) } }) as { content: Array<{ text: string }> };
      const answer = JSON.parse(reply.content[0]!.text);
      assert.deepEqual(Object.keys(answer).slice(0, 2), ['total', 'nextCursor'], 'said before the list');
      assert.equal('note' in answer, answer.nextCursor !== null);
      if (answer.note) assert.match(answer.note, new RegExp(`${answer.items.length} decisions of ${answer.total} in all.*cursor`));
      seen.push(...answer.items.map((d: any) => d.record.id));
      total = answer.total;
      cursor = answer.nextCursor ?? undefined;
      more = !!cursor;
    }
    await mcp.close();
    assert.equal(seen.length, total);
    assert.equal(new Set(seen).size, total);
  });
});
