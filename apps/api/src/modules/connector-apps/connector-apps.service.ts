// ADR-0027 work apps: connections to GitHub, Slack, Jira, Google Drive and e-mail, and reading them. An item read
// becomes a source of kind `import` through SourcesService, exactly as an imported conversation does: a changed item is
// a new revision, an unchanged one nothing, and one the owner deleted is not brought back. Reading never creates a
// record: a person marks, confirms and rejects, as everywhere.
//
// Reading runs as a job (ADR-0017) of the person who asked, or, in the background, of the person who connected the app;
// the job runner checks that they are still a member holding `manage_work_apps`. The key of a connection is sealed with
// POII_WORK_APPS_ENCRYPTION_KEY and bound to its row; it is opened only to read, and never logged or returned.
import { Inject, Injectable, Optional, type OnApplicationShutdown } from '@nestjs/common';
import {
  WORK_APPS_MAX, type CreateWorkAppRequest, type UpdateWorkAppRequest, type WorkAppCounts, type WorkAppSettings, type WorkAppsResponse, type WorkAppView,
} from '@poii/contracts';
import { and, asc, count, desc, eq, inArray, isNotNull, lte, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { ConnectorApps } from '../../adapters/connector-apps.js';
import { openSecret, sealSecret } from '../../adapters/identity-secrets.js';
import { requireCapability } from '../../authorization/authorization.js';
import { audit } from '../../common/audit.js';
import { backgroundFailed } from '../../common/background-failure.js';
import { AppError, badRequest, conflict, notFound } from '../../common/errors.js';
import type { RequestContext } from '../../common/request-context.js';
import { DB, SETTINGS } from '../../common/tokens.js';
import { iso, newId, sha256Hex } from '../../common/util.js';
import type { Settings } from '../../config.js';
import type { Db } from '../../db/client.js';
import { connectorApp, job, source, sourceRevision, sourceTombstone } from '../../db/schema/index.js';
import type { ConnectorAppRow } from '../../db/schema/connector-apps.js';
import type { Exec } from '../../db/types.js';
import { renderConnectorAppItem, WORK_APP_IMPORTED_FROM, WORK_APP_NAMES } from '../../domain/connector-app-text.js';
import { ErrorReporter } from '../../error-tracking/reporter.js';
import { enqueueJob, JobCancelled, JobFailed, JobRunner, type JobRun } from '../../jobs/job-runner.js';
import { ConnectorAppProblem, type ConnectorAppItem, type ConnectorAppPage, type ConnectorAppSession } from '../../ports/connector-app.js';
import { SourcesService } from '../sources/sources.service.js';

export const CONNECTOR_APPS = Symbol('CONNECTOR_APPS');
export const READ_WORK_APP = 'work_app.read';
/** Due connections queued in one go; the rest follow a minute later. */
const DUE_PER_TICK = 20;
const TICK_MS = 60_000;
/** One job reads for at most this long, then hands over to another, so imports and backups get their turn. */
export const READ_SLICE_MS = 90_000;
const DEFAULT_READ_DAYS = 30;
const IMPORT_FORMAT = 'poii.work-app';
const NONE: WorkAppCounts = { added: 0, revised: 0, unchanged: 0, leftOut: 0 };

type Create = z.output<typeof CreateWorkAppRequest>;
type Update = z.output<typeof UpdateWorkAppRequest>;
type CreateSourceInput = Parameters<SourcesService['create']>[1];
/** What one job read. `done`: the places read to the end, which the job that follows leaves out. */
interface Slice { totals: WorkAppCounts; finished: boolean; done: unknown[] }

const add = (a: WorkAppCounts, b: WorkAppCounts): WorkAppCounts => ({
  added: a.added + b.added, revised: a.revised + b.revised, unchanged: a.unchanged + b.unchanged, leftOut: a.leftOut + b.leftOut,
});
const secretContext = (id: string) => `connector_app:${id}:key`;
const minutesFrom = (at: Date, minutes: number) => new Date(at.getTime() + minutes * 60_000);

@Injectable()
export class ConnectorAppsService implements OnApplicationShutdown {
  private timer: NodeJS.Timeout | null = null;
  private ticking: Promise<number> | null = null;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(SETTINGS) private readonly settings: Settings,
    @Inject(CONNECTOR_APPS) private readonly apps: ConnectorApps,
    @Inject(SourcesService) private readonly sources: SourcesService,
    @Inject(JobRunner) runner: JobRunner,
    @Optional() @Inject(ErrorReporter) private readonly reporter?: ErrorReporter,
  ) {
    runner.register(READ_WORK_APP, 'manage_work_apps', run => this.runRead(run));
  }

  private get key(): Buffer {
    return this.settings.connectorApps!.encryptionKey;
  }

  // ----- connections --------------------------------------------------------------------------------

  async list(ctx: RequestContext): Promise<WorkAppsResponse> {
    requireCapability(ctx.actor, 'manage_work_apps');
    const rows = await this.rows(eq(connectorApp.workspaceId, ctx.workspace.id));
    return { items: rows.map(r => this.view(r.app, r.jobStatus)), max: WORK_APPS_MAX };
  }

  async create(ctx: RequestContext, input: Create): Promise<WorkAppView> {
    requireCapability(ctx.actor, 'manage_work_apps');
    await this.assertRoom(this.db.orm, ctx.workspace.id);
    const account = await this.check(input.settings, input.secret);
    const id = newId();
    const now = new Date();
    await this.db.orm.transaction(async tx => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`poii.connector-apps:${ctx.workspace.id}`}))`);
      await this.assertRoom(tx, ctx.workspace.id);
      await tx.insert(connectorApp).values({
        id, workspaceId: ctx.workspace.id, createdByActorId: ctx.actor.id, app: input.settings.app, name: input.name, settings: input.settings,
        account, sealedSecret: sealSecret(this.key, input.secret, secretContext(id)), aiAllowed: input.aiAllowed, background: input.background,
        everyMinutes: input.everyMinutes, readFrom: input.readFrom ? new Date(input.readFrom) : minutesFrom(now, -DEFAULT_READ_DAYS * 1440),
        totals: NONE, nextReadAt: input.background ? now : null,
      });
      await audit(tx, ctx, 'work_app.connected', 'connector_app', id, {
        app: input.settings.app, name: input.name, settings: input.settings, aiAllowed: input.aiAllowed, background: input.background, everyMinutes: input.everyMinutes,
      });
    });
    return this.one(ctx, id);
  }

  async update(ctx: RequestContext, id: string, input: Update): Promise<WorkAppView> {
    requireCapability(ctx.actor, 'manage_work_apps');
    const before = await this.find(this.db.orm, ctx, id);
    if (input.settings && input.settings.app !== before.app) throw badRequest('work_app_differs', 'A connection stays with its app; connect the other app instead');
    const settings = input.settings ?? before.settings;
    // Settings come with the key (contracts), so a stored key is only ever used where it was given for.
    const account = input.secret === undefined ? before.account : await this.check(settings, input.secret);
    await this.db.orm.transaction(async tx => {
      const row = await this.find(tx, ctx, id, true);
      const background = input.background ?? row.background;
      const checked = input.secret !== undefined;
      const needsAttention = checked ? false : row.needsAttention;
      const restart = background && !needsAttention && (!row.background || row.needsAttention || input.everyMinutes !== undefined);
      await tx.update(connectorApp).set({
        name: input.name ?? row.name, settings, account, aiAllowed: input.aiAllowed ?? row.aiAllowed, background,
        everyMinutes: input.everyMinutes ?? row.everyMinutes, needsAttention,
        ...(checked ? { sealedSecret: sealSecret(this.key, input.secret!, secretContext(id)), problem: null } : {}),
        nextReadAt: !background || needsAttention ? null : restart ? new Date() : row.nextReadAt, updatedAt: new Date(),
      }).where(eq(connectorApp.id, id));
      const { secret, ...changes } = input;
      await audit(tx, ctx, 'work_app.updated', 'connector_app', id, { app: row.app, changes: { ...changes, ...(secret === undefined ? {} : { key: 'replaced' }) } });
    });
    return this.one(ctx, id);
  }

  /** Starts a reading, or answers with the one already on its way. */
  async readNow(ctx: RequestContext, id: string): Promise<WorkAppView> {
    requireCapability(ctx.actor, 'manage_work_apps');
    await this.db.orm.transaction(async tx => {
      const row = await this.find(tx, ctx, id, true);
      if (await this.busy(tx, row)) return;
      const queued = await enqueueJob(tx, ctx, READ_WORK_APP, { connectionId: id, byPerson: true }, { maxAttempts: 1 });
      await tx.update(connectorApp).set({ jobId: queued.id }).where(eq(connectorApp.id, id));
    });
    return this.one(ctx, id);
  }

  async remove(ctx: RequestContext, id: string): Promise<void> {
    requireCapability(ctx.actor, 'manage_work_apps');
    await this.db.orm.transaction(async tx => {
      const row = await this.find(tx, ctx, id, true);
      if (row.jobId) await tx.update(job).set({ cancelRequested: true }).where(and(eq(job.id, row.jobId), inArray(job.status, ['queued', 'running'])));
      await tx.delete(connectorApp).where(eq(connectorApp.id, id));
      await audit(tx, ctx, 'work_app.disconnected', 'connector_app', id, { app: row.app, name: row.name, totals: row.totals });
    });
  }

  /** Signs in and out once, so a wrong key or place is said before anything is stored. Answers whose key it is. */
  private async check(settings: WorkAppSettings, secret: string): Promise<string> {
    try {
      const session = await this.apps[settings.app].open(settings, secret);
      await session.close();
      return session.account.slice(0, 300);
    } catch (error) {
      if (!(error instanceof ConnectorAppProblem)) throw error;
      if (error.code === 'refused') throw badRequest('work_app_refused', error.message);
      throw new AppError(503, `work_app_${error.code}`, error.message);
    }
  }

  private async assertRoom(exec: Exec, workspaceId: string): Promise<void> {
    const n = (await exec.select({ n: count() }).from(connectorApp).where(eq(connectorApp.workspaceId, workspaceId)))[0]!.n;
    if (Number(n) >= WORK_APPS_MAX) throw conflict('work_apps_full', `At most ${WORK_APPS_MAX} connections; disconnect one first`);
  }

  private async find(exec: Exec, ctx: RequestContext, id: string, lock = false): Promise<ConnectorAppRow> {
    const query = exec.select().from(connectorApp).where(and(eq(connectorApp.id, id), eq(connectorApp.workspaceId, ctx.workspace.id)));
    const row = (await (lock ? query.for('update') : query))[0];
    if (!row) throw notFound('Connection');
    return row;
  }

  private rows(where: ReturnType<typeof and>) {
    return this.db.orm.select({ app: connectorApp, jobStatus: job.status }).from(connectorApp).leftJoin(job, eq(job.id, connectorApp.jobId))
      .where(where).orderBy(desc(connectorApp.createdAt), desc(connectorApp.id)).limit(WORK_APPS_MAX);
  }

  private async one(ctx: RequestContext, id: string): Promise<WorkAppView> {
    const row = (await this.rows(and(eq(connectorApp.id, id), eq(connectorApp.workspaceId, ctx.workspace.id))))[0];
    if (!row) throw notFound('Connection');
    return this.view(row.app, row.jobStatus);
  }

  private view(row: ConnectorAppRow, jobStatus: string | null): WorkAppView {
    const reading = jobStatus === 'queued' || jobStatus === 'running';
    return {
      id: row.id, name: row.name, settings: row.settings, account: row.account, aiAllowed: row.aiAllowed, background: row.background,
      everyMinutes: row.everyMinutes, readFrom: iso(row.readFrom), state: reading ? 'reading' : row.needsAttention ? 'needs_attention' : 'ready',
      jobId: reading ? row.jobId : null, lastReadAt: iso(row.lastReadAt), nextReadAt: iso(row.nextReadAt), totals: row.totals, problem: row.problem ?? null,
      createdAt: iso(row.createdAt),
    };
  }

  // ----- background reading -------------------------------------------------------------------------

  /** main.ts starts this once the API listens. The timer never keeps the process alive. */
  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.tick(); }, TICK_MS);
    this.timer.unref();
    void this.tick();
  }

  /** Adds a job for every connection that is due. Never rejects. Answers how many. */
  tick(now: Date = new Date()): Promise<number> {
    this.ticking ??= this.enqueueDue(now)
      .catch((error: unknown) => {
        backgroundFailed(error, { event: 'work_app.schedule_failed', kind: READ_WORK_APP, code: 'schedule_failed' }, this.reporter);
        return 0;
      })
      .finally(() => { this.ticking = null; });
    return this.ticking;
  }

  private enqueueDue(now: Date): Promise<number> {
    return this.db.orm.transaction(async tx => {
      const due = await tx.select().from(connectorApp).where(and(isNotNull(connectorApp.nextReadAt), lte(connectorApp.nextReadAt, now)))
        .orderBy(asc(connectorApp.nextReadAt)).limit(DUE_PER_TICK).for('update', { skipLocked: true });
      let queued = 0;
      for (const row of due) {
        const patch: Partial<ConnectorAppRow> = { nextReadAt: minutesFrom(now, row.everyMinutes) };
        if (!(await this.busy(tx, row))) {
          patch.jobId = newId();
          await tx.insert(job).values({
            id: patch.jobId, workspaceId: row.workspaceId, createdByActorId: row.createdByActorId, kind: READ_WORK_APP,
            payload: { connectionId: row.id, byPerson: false }, maxAttempts: 1,
          });
          queued++;
        }
        await tx.update(connectorApp).set(patch).where(eq(connectorApp.id, row.id));
      }
      return queued;
    });
  }

  private async busy(exec: Exec, row: ConnectorAppRow): Promise<boolean> {
    if (!row.jobId) return false;
    return (await exec.select({ id: job.id }).from(job).where(and(eq(job.id, row.jobId), inArray(job.status, ['queued', 'running'])))).length > 0;
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.ticking;
  }

  // ----- reading ------------------------------------------------------------------------------------

  private async runRead(run: JobRun): Promise<Record<string, unknown>> {
    const { ctx } = run;
    const id = String(run.job.payload.connectionId);
    const byPerson = run.job.payload.byPerson === true;
    const row = await this.find(this.db.orm, ctx, id).catch(() => { throw new JobCancelled(); });
    const secret = openSecret(this.key, row.sealedSecret, secretContext(id));
    let read: Slice;
    try {
      if (secret === undefined) throw new ConnectorAppProblem('refused', 'POII can no longer open the stored key, because the server’s encryption key changed. Enter the app’s key again.');
      read = await this.readAll(run, row, secret, byPerson);
    } catch (error) {
      if (error instanceof JobCancelled) throw error;
      if (!(error instanceof ConnectorAppProblem)) {
        // The job says what kind of error it was; the connection only that it happened, never an error's own message.
        await this.failed(id, new ConnectorAppProblem('unavailable', 'Reading stopped on an unexpected error.'));
        throw error;
      }
      await this.failed(id, error);
      throw new JobFailed(`work_app_${error.code}`, error.message);
    }
    await this.db.orm.transaction(async tx => {
      const now = new Date();
      if (read.finished) {
        await tx.update(connectorApp).set({ lastReadAt: now, problem: null, needsAttention: false, updatedAt: now }).where(eq(connectorApp.id, id));
      } else {
        const still = await tx.select({ id: connectorApp.id }).from(connectorApp).where(eq(connectorApp.id, id)).for('update');
        if (still.length) {
          const next = await enqueueJob(tx, ctx, READ_WORK_APP, { connectionId: id, byPerson, done: read.done }, { maxAttempts: 1 });
          await tx.update(connectorApp).set({ jobId: next.id }).where(eq(connectorApp.id, id));
        }
      }
      if (read.totals.added || read.totals.revised) await audit(tx, ctx, 'work_app.read', 'connector_app', id, { app: row.app, ...read.totals });
    });
    return { connectionId: id, ...read.totals, finished: read.finished };
  }

  /** Words for the screen; a refusal stops background reading until a person changes the connection. */
  private async failed(id: string, problem: ConnectorAppProblem): Promise<void> {
    await this.db.orm.update(connectorApp).set({
      problem: { code: `work_app_${problem.code}`, message: problem.message }, updatedAt: new Date(),
      ...(problem.code === 'refused' ? { needsAttention: true, nextReadAt: null } : {}),
      // Not before the app allows it; and only where background reading is on.
      ...(problem.code === 'busy' && problem.retryAt
        ? { nextReadAt: sql`CASE WHEN ${connectorApp.background} THEN ${problem.retryAt.toISOString()}::timestamptz END` } : {}),
    }).where(eq(connectorApp.id, id));
  }

  private async readAll(run: JobRun, row: ConnectorAppRow, secret: string, byPerson: boolean): Promise<Slice> {
    const until = Date.now() + READ_SLICE_MS;
    const session: ConnectorAppSession = await this.apps[row.settings.app].open(row.settings, secret);
    let totals = NONE;
    const done = new Set<unknown>(Array.isArray(run.job.payload.done) ? run.job.payload.done : []);
    try {
      for (const place of session.places) {
        if (done.has(place)) continue;
        let cursor = row.cursors[place] ?? null;
        for (let more = true; more;) {
          if (await run.cancelled()) throw new JobCancelled();
          const page: ConnectorAppPage = await session.read(place, cursor, { readFrom: row.readFrom, now: new Date(), byPerson });
          if (page.more && JSON.stringify(page.cursor) === JSON.stringify(cursor)) {
            throw new ConnectorAppProblem('unavailable', `${WORK_APP_NAMES[row.settings.app]} kept sending the same page. POII tries again later.`);
          }
          const counts = await this.save(run.ctx, row, page);
          if (!(await this.keep(row.id, place, page.cursor, counts))) throw new JobCancelled();
          totals = add(totals, counts);
          cursor = page.cursor;
          more = page.more;
          await run.progress(totals.added + totals.revised, null, `${totals.added + totals.revised} new or changed so far`);
          if (more && Date.now() >= until) return { totals, finished: false, done: [...done] };
        }
        done.add(place);
        if (Date.now() >= until && place !== session.places.at(-1)) return { totals, finished: false, done: [...done] };
      }
    } finally {
      await session.close();
    }
    return { totals, finished: true, done: [...done] };
  }

  /** The page's place and counts, once its items are saved. False when the connection is gone. */
  private async keep(id: string, place: string, cursor: Record<string, unknown>, counts: WorkAppCounts): Promise<boolean> {
    return this.db.orm.transaction(async tx => {
      const row = (await tx.select({ cursors: connectorApp.cursors, totals: connectorApp.totals }).from(connectorApp).where(eq(connectorApp.id, id)).for('update'))[0];
      if (!row) return false;
      await tx.update(connectorApp).set({ cursors: { ...row.cursors, [place]: cursor }, totals: add(row.totals, counts) }).where(eq(connectorApp.id, id));
      return true;
    });
  }

  /** Saves a page's items as sources. What POII holds of them is read in two queries for the whole page. */
  private async save(ctx: RequestContext, row: ConnectorAppRow, page: ConnectorAppPage): Promise<WorkAppCounts> {
    const counts = { ...NONE, leftOut: page.leftOut };
    const keys = [...new Set(page.items.map(item => originKey(item)))];
    if (!keys.length) return counts;
    const held = await this.held(ctx.workspace.id, keys);
    const deleted = new Set((await this.db.orm.select({ key: sourceTombstone.originKey }).from(sourceTombstone)
      .where(and(eq(sourceTombstone.workspaceId, ctx.workspace.id), inArray(sourceTombstone.originKey, keys)))).map(r => r.key));
    // Someone may have made the connection never-send while it reads: the strictest setting at this moment counts.
    const aiAllowed = (await this.db.orm.select({ v: connectorApp.aiAllowed }).from(connectorApp).where(eq(connectorApp.id, row.id)))[0]?.v ?? false;
    for (const item of page.items) {
      const key = originKey(item);
      const known = held.get(key);
      if (!known && deleted.has(key)) counts.leftOut++;
      else counts[await this.saveOne(ctx, row, item, key, known, aiAllowed)]++;
    }
    return counts;
  }

  private async saveOne(
    ctx: RequestContext, row: ConnectorAppRow, item: ConnectorAppItem, key: string, known: Set<string> | undefined, aiAllowed: boolean,
  ): Promise<'added' | 'revised' | 'unchanged'> {
    const { title, content } = renderConnectorAppItem(row.settings.app, item);
    const sha = sha256Hex(content);
    if (known?.has(sha)) return 'unchanged';
    // For a source already held, create() records the arrival and makes it never-send if the connection now is, before
    // the new text is added.
    const { view, created, arrivalId } = await this.sources.create(ctx, {
      title, kind: 'import' as CreateSourceInput['kind'], content, mediaType: 'text/markdown', originKey: key, aiAllowed,
      origin: {
        importedFrom: WORK_APP_IMPORTED_FROM, format: IMPORT_FORMAT, formatVersion: 1, app: row.settings.app, itemKind: item.kind, connectionId: row.id,
        connectionName: row.name, ...(item.url ? { url: item.url.slice(0, 2_000) } : {}),
      },
    });
    if (created) return 'added';
    // The same text is already held as another source, or this item arrived by another reading a moment ago.
    if (view.originKey !== key || view.currentRevision.contentSha256 === sha) return 'unchanged';
    try {
      const { created: revised } = await this.sources.addRevision(ctx, view.id, { content, note: `Read again from ${WORK_APP_NAMES[row.settings.app]}` }, { arrivalId });
      return revised ? 'revised' : 'unchanged';
    } catch (error) {
      if (error instanceof AppError && error.code === 'revision_content_exists') return 'unchanged';
      throw error;
    }
  }

  /** The content hashes of every revision held, by origin key. */
  private async held(workspaceId: string, keys: string[]): Promise<Map<string, Set<string>>> {
    const rows = await this.db.orm.select({ key: source.originKey, sha: sourceRevision.contentSha256 }).from(source)
      .innerJoin(sourceRevision, eq(sourceRevision.sourceId, source.id)).where(and(eq(source.workspaceId, workspaceId), inArray(source.originKey, keys)));
    const out = new Map<string, Set<string>>();
    for (const row of rows) {
      out.set(row.key!, (out.get(row.key!) ?? new Set<string>()).add(row.sha));
    }
    return out;
  }
}

/** At most 500 characters (contracts); a longer key keeps its start and ends in its hash. */
const originKey = (item: ConnectorAppItem) => (item.key.length <= 400 ? item.key : `${item.key.slice(0, 320)}:${sha256Hex(item.key)}`);
