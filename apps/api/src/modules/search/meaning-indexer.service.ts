import { Inject, Injectable, Optional, type OnApplicationShutdown } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { CHAT_QUIET_MINUTES, itemQualifies, recordQualifies, sourceQualifies } from '../../ai/disclosure-meaning.js';
import { backgroundFailed } from '../../common/background-failure.js';
import { DB, EMBEDDING_PORT } from '../../common/tokens.js';
import { newId } from '../../common/util.js';
import type { Db } from '../../db/client.js';
import { meaningVector } from '../../db/schema/index.js';
import type { Exec } from '../../db/types.js';
import { ErrorReporter } from '../../error-tracking/reporter.js';
import { signBits, toBytes } from '../../meaning/vectors.js';
import type { EmbeddingPort } from '../../ports/embedding.js';

/** Passages read per step. Each step is stored before the next, so a stop loses little. */
const BATCH = 8;
/** A passage shorter than this ("Yes, go ahead.") says too little by itself; the words still find it. */
export const MIN_READ_CHARS = 20;
const IDLE_MS = 15_000;
const RETRY_MS = 60_000;
const RETRY_MAX_MS = 60 * 60_000;
/** Something that failed this often is passed over until the API starts again, so it cannot hold up the rest. */
const MAX_FAILURES = 2;

type Revision = { id: string; source_id: string; workspace_id: string; actor_id: string };
type RecordToRead = { id: string; workspace_id: string; version_no: number; actor_id: string; title: string; body: string };

/** What the model reads of a stored text: without the importer's quote marks at the start of each line. */
export const readable = (text: string): string => text.replace(/^[ \t]*(?:>[ \t]?)+/gm, '').trim();

/** The sources (newest revisions that have passages) and records that qualify and are not wholly read by this model. */
const waitingRevisions = (model: string) => sql`
  FROM source_revision r JOIN source s ON s.id = r.source_id
  WHERE r.normalised_sha256 IS NOT NULL AND ${sourceQualifies}
    AND (s.kind <> 'chat' OR r.created_at < now() - make_interval(mins => ${CHAT_QUIET_MINUTES}))
    AND NOT EXISTS (SELECT 1 FROM meaning_item i WHERE i.revision_id = r.id AND i.model = ${model} AND i.finished_at IS NOT NULL)`;
const waitingRecords = (model: string) => sql`
  FROM record rec
  WHERE ${recordQualifies}
    AND NOT EXISTS (SELECT 1 FROM meaning_item i WHERE i.record_id = rec.id AND i.model = ${model} AND i.record_version_no = rec.version_no AND i.finished_at IS NOT NULL)`;

/** Whether anything of a workspace is still to be read, so a search can say that it may be missing something. */
export async function somethingWaits(exec: Exec, workspaceId: string, model: string): Promise<boolean> {
  const { rows } = await exec.execute<{ waits: boolean }>(sql`SELECT
    EXISTS (SELECT 1 ${waitingRevisions(model)} AND s.workspace_id = ${workspaceId})
    OR EXISTS (SELECT 1 ${waitingRecords(model)} AND rec.workspace_id = ${workspaceId}) AS waits`);
  return rows[0]!.waits;
}

/**
 * ADR-0028: reads sources and records for search by meaning, in the background, newest first, while the feature is on.
 * main.ts starts it once the API listens. It works at most half of the time, because the API shares its processor with
 * the model. What no longer qualifies (never-send, replaced by a newer version, another model's) is removed first.
 */
@Injectable()
export class MeaningIndexer implements OnApplicationShutdown {
  private stopping = false;
  private timer: NodeJS.Timeout | null = null;
  private wake: (() => void) | null = null;
  private running: Promise<void> | null = null;
  private failures = 0;
  private readonly failed = new Map<string, number>();

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(EMBEDDING_PORT) private readonly embedding: EmbeddingPort | null,
    @Optional() @Inject(ErrorReporter) private readonly reporter?: ErrorReporter,
  ) {}

  /** Starts the background reading; nothing while the feature is off. */
  start(): void {
    if (!this.embedding || this.running || this.stopping) return;
    this.running = this.loop(this.embedding);
  }

  private async loop(embedding: EmbeddingPort): Promise<void> {
    while (!this.stopping) {
      let wait: number;
      try {
        await embedding.start();
        const startedAt = performance.now();
        const worked = await this.step();
        wait = worked ? performance.now() - startedAt : IDLE_MS;
        this.failures = 0;
      } catch (error) {
        if (this.stopping) return;
        wait = Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** this.failures++);
        backgroundFailed(error, {
          event: 'meaning.index.failed', kind: 'meaning.index', code: 'meaning_index_failed', fields: { retryInMs: wait },
        }, this.reporter);
      }
      await this.pause(wait);
    }
  }

  private async pause(ms: number): Promise<void> {
    if (this.stopping) return;
    await new Promise<void>(resolve => {
      this.wake = resolve;
      this.timer = setTimeout(resolve, ms);
      this.timer.unref();
    });
    if (this.timer) clearTimeout(this.timer);
  }

  /** Reads everything that waits, without pauses. For tests and measurements. */
  async drain(): Promise<void> {
    while (await this.step()) {
      // keep going while there is work
    }
  }

  /** One step: removes what no longer qualifies, then reads the next few records or passages. False: nothing waits. */
  async step(): Promise<boolean> {
    if (!this.embedding) return false;
    const { model } = this.embedding;
    await this.db.orm.execute(sql`DELETE FROM meaning_item i WHERE NOT ${itemQualifies(model)}`);
    const skip = [...this.failed].filter(([, times]) => times >= MAX_FAILURES).map(([id]) => id);
    const skipped = (id: ReturnType<typeof sql>) => (skip.length ? sql`AND ${id} NOT IN (${sql.join(skip.map(s => sql`${s}`), sql`, `)})` : sql``);

    const records = (await this.db.orm.execute<RecordToRead>(sql`
      SELECT rec.id, rec.workspace_id, rec.version_no, rec.created_by_actor_id AS actor_id, rec.title, rec.body
      ${waitingRecords(model)} ${skipped(sql`rec.id`)} ORDER BY rec.id DESC LIMIT ${BATCH}`)).rows;
    if (records.length) {
      await this.guarded(records.map(r => r.id), () => this.readRecords(this.embedding!, records));
      return true;
    }
    const revision = (await this.db.orm.execute<Revision>(sql`
      SELECT r.id, s.id AS source_id, s.workspace_id, r.created_by_actor_id AS actor_id
      ${waitingRevisions(model)} ${skipped(sql`r.id`)} ORDER BY r.id DESC LIMIT 1`)).rows[0];
    if (!revision) return false;
    await this.guarded([revision.id], () => this.readPassages(this.embedding!, revision));
    return true;
  }

  private async guarded(ids: string[], work: () => Promise<void>): Promise<void> {
    try {
      await work();
      for (const id of ids) this.failed.delete(id);
    } catch (error) {
      for (const id of ids) this.failed.set(id, (this.failed.get(id) ?? 0) + 1);
      throw error;
    }
  }

  private async readRecords(embedding: EmbeddingPort, records: RecordToRead[]): Promise<void> {
    const vectors = await embedding.embed(records.map(r => `${r.title}\n${readable(r.body)}`));
    await this.db.orm.transaction(async tx => {
      for (const [n, r] of records.entries()) {
        // Again, now that it is stored: the record as it was read, still allowed.
        const still = await tx.execute(sql`SELECT 1 FROM record rec WHERE rec.id = ${r.id} AND rec.version_no = ${r.version_no} AND ${recordQualifies} FOR SHARE OF rec`);
        if (!still.rows.length) continue;
        const item = (await tx.execute<{ id: string }>(sql`
          INSERT INTO meaning_item (id, workspace_id, model, record_id, record_version_no, finished_at, created_by_actor_id)
          VALUES (${newId()}, ${r.workspace_id}, ${embedding.model}, ${r.id}, ${r.version_no}, now(), ${r.actor_id})
          ON CONFLICT (record_id) DO NOTHING RETURNING id`)).rows[0];
        if (item) await this.store(tx, item.id, r.workspace_id, r.actor_id, [{ passageId: null, vectors: vectors[n]! }]);
      }
    });
  }

  private async readPassages(embedding: EmbeddingPort, revision: Revision): Promise<void> {
    const passages = (await this.db.orm.execute<{ id: string; content_text: string }>(sql`
      SELECT p.id, p.content_text FROM source_passage p
      WHERE p.revision_id = ${revision.id} AND char_length(p.content_text) >= ${MIN_READ_CHARS}
        AND NOT EXISTS (SELECT 1 FROM meaning_vector v WHERE v.passage_id = p.id)
      ORDER BY p.ordinal LIMIT ${BATCH + 1}`)).rows;
    const batch = passages.slice(0, BATCH);
    const vectors = await embedding.embed(batch.map(p => readable(p.content_text)));
    await this.db.orm.transaction(async tx => {
      const still = await tx.execute(sql`SELECT 1 FROM source s JOIN source_revision r ON r.source_id = s.id
        WHERE r.id = ${revision.id} AND ${sourceQualifies} FOR SHARE OF s`);
      if (!still.rows.length) return;
      const finished = passages.length <= BATCH ? sql`now()` : sql`NULL`;
      const item = (await tx.execute<{ id: string }>(sql`
        INSERT INTO meaning_item (id, workspace_id, model, source_id, revision_id, finished_at, created_by_actor_id)
        VALUES (${newId()}, ${revision.workspace_id}, ${embedding.model}, ${revision.source_id}, ${revision.id}, ${finished}, ${revision.actor_id})
        ON CONFLICT (revision_id) DO UPDATE SET finished_at = excluded.finished_at RETURNING id`)).rows[0]!;
      await this.store(tx, item.id, revision.workspace_id, revision.actor_id, batch.map((p, n) => ({ passageId: p.id, vectors: vectors[n]! })));
    });
  }

  private async store(
    tx: Exec, itemId: string, workspaceId: string, actorId: string, read: Array<{ passageId: string | null; vectors: Float32Array[] }>,
  ): Promise<void> {
    const rows = read.flatMap(({ passageId, vectors }) => vectors.map((vector, part) => ({
      id: newId(), workspaceId, itemId, passageId, part, signs: signBits(vector), numbers: toBytes(vector), createdByActorId: actorId,
    })));
    // Nothing on conflict: during a deploy two API processes may read the same source.
    if (rows.length) await tx.insert(meaningVector).values(rows).onConflictDoNothing();
  }

  async onApplicationShutdown(): Promise<void> {
    this.stopping = true;
    this.wake?.();
    await this.embedding?.close();
    await this.running;
  }
}
