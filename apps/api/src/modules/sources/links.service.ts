// Typed links between sources (ADR-0015 §6, recognition level 7): same as, replaces, supports, contradicts, mentions,
// comes from. A person with authority links (confirmed); an owner token suggests; recognition suggests "same as" when a
// new source has the same normalised text (level 2) or is identified the same way (level 5) as another. Only a person
// with authority decides suggestions, and a rejected suggestion does not come back. A link never merges, changes or
// deletes a source.
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { CreateLinkRequest, DecideLinkRequest, LinkView, ListLinksQuery } from '@poii/contracts';
import { and, eq, inArray, or, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { assertSourceReadableByAi } from '../../ai/disclosure.js';
import { can, requireCapability } from '../../authorization/authorization.js';
import { audit } from '../../common/audit.js';
import { conflict, notFound } from '../../common/errors.js';
import type { RequestContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { iso, newId } from '../../common/util.js';
import type { Db } from '../../db/client.js';
import { source, sourceLink } from '../../db/schema/index.js';
import type { Exec } from '../../db/types.js';
import { RecognitionService } from './recognition.service.js';
import { findSource } from './sources.repository.js';
import { SourcesService } from './sources.service.js';

type LinkRow = typeof sourceLink.$inferSelect;

/** `same_as` has no direction: the smaller id goes first, so each pair is stored once. */
const ordered = (kind: LinkRow['kind'], from: string, to: string) => (kind === 'same_as' && to < from ? { from: to, to: from } : { from, to });

@Injectable()
export class LinksService implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(SourcesService) private readonly sources: SourcesService,
    @Inject(RecognitionService) private readonly recognition: RecognitionService,
  ) {}

  onModuleInit() {
    this.sources.onCreated((ctx, sourceId) => this.suggestOnArrival(ctx, sourceId));
  }

  private async views(exec: Exec, rows: LinkRow[]): Promise<LinkView[]> {
    if (!rows.length) return [];
    const ids = [...new Set(rows.flatMap(r => [r.fromSourceId, r.toSourceId]))];
    const titles = new Map((await exec.select({ id: source.id, title: source.title }).from(source).where(inArray(source.id, ids))).map(s => [s.id, s.title]));
    return rows.map(r => ({
      id: r.id, kind: r.kind,
      fromSource: { id: r.fromSourceId, title: titles.get(r.fromSourceId) ?? '' }, toSource: { id: r.toSourceId, title: titles.get(r.toSourceId) ?? '' },
      madeBy: r.madeBy, madeByActorId: r.madeByActorId, state: r.state, basis: r.basis, note: r.note,
      createdAt: iso(r.createdAt), decidedAt: iso(r.decidedAt),
    }));
  }

  /** A person with authority links (confirmed, or confirms a suggestion, or takes back a rejection); a token suggests. */
  async link(ctx: RequestContext, input: z.output<typeof CreateLinkRequest>): Promise<{ view: LinkView; created: boolean }> {
    requireCapability(ctx.actor, 'propose');
    const decides = ctx.actor.kind === 'person' && can(ctx.actor, 'confirm');
    const { from, to } = ordered(input.kind, input.fromSourceId, input.toSourceId);
    const result = await this.db.orm.transaction(async tx => {
      const found = await tx.select({ id: source.id }).from(source).where(and(eq(source.workspaceId, ctx.workspace.id), inArray(source.id, [from, to])));
      if (found.length !== 2) throw notFound('Source');
      const existing = (await tx.select().from(sourceLink)
        .where(and(eq(sourceLink.fromSourceId, from), eq(sourceLink.toSourceId, to), eq(sourceLink.kind, input.kind))).for('update'))[0];
      if (existing) {
        if (existing.state === 'confirmed' || (!decides && existing.state === 'suggested')) return { row: existing, created: false };
        if (!decides) throw conflict('suggestion_rejected', 'This link was rejected before; it is not suggested again', { linkId: existing.id });
        const row = (await tx.update(sourceLink).set({ state: 'confirmed', decidedAt: new Date(), decidedByActorId: ctx.actor.id, ...(input.note ? { note: input.note } : {}) })
          .where(eq(sourceLink.id, existing.id)).returning())[0]!;
        await audit(tx, ctx, 'link.confirmed', 'source_link', row.id, { kind: input.kind, from, to, was: existing.state });
        return { row, created: false };
      }
      const row = (await tx.insert(sourceLink).values({
        id: newId(), workspaceId: ctx.workspace.id, fromSourceId: from, toSourceId: to, kind: input.kind, madeBy: decides ? 'person' : 'agent',
        madeByActorId: ctx.actor.id, state: decides ? 'confirmed' : 'suggested', note: input.note,
        ...(decides ? { decidedAt: new Date(), decidedByActorId: ctx.actor.id } : {}),
      }).returning())[0]!;
      await audit(tx, ctx, decides ? 'link.created' : 'link.suggested', 'source_link', row.id, { kind: input.kind, from, to });
      return { row, created: true };
    });
    return { view: (await this.views(this.db.orm, [result.row]))[0]!, created: result.created };
  }

  async decide(ctx: RequestContext, id: string, input: z.output<typeof DecideLinkRequest>): Promise<LinkView> {
    requireCapability(ctx.actor, 'confirm');
    const row = await this.db.orm.transaction(async tx => {
      const before = (await tx.select().from(sourceLink).where(and(eq(sourceLink.id, id), eq(sourceLink.workspaceId, ctx.workspace.id))).for('update'))[0];
      if (!before) throw notFound('Link');
      if (before.state === input.state) return before;
      const after = (await tx.update(sourceLink).set({ state: input.state, decidedAt: new Date(), decidedByActorId: ctx.actor.id })
        .where(eq(sourceLink.id, id)).returning())[0]!;
      await audit(tx, ctx, input.state === 'confirmed' ? 'link.confirmed' : 'link.rejected', 'source_link', id, { kind: before.kind, was: before.state });
      return after;
    });
    return (await this.views(this.db.orm, [row]))[0]!;
  }

  /** Removes a link. Removing a rejection lets it be suggested again. */
  async remove(ctx: RequestContext, id: string): Promise<void> {
    requireCapability(ctx.actor, 'confirm');
    await this.db.orm.transaction(async tx => {
      const row = (await tx.delete(sourceLink).where(and(eq(sourceLink.id, id), eq(sourceLink.workspaceId, ctx.workspace.id))).returning())[0];
      if (!row) throw notFound('Link');
      await audit(tx, ctx, 'link.removed', 'source_link', id, { kind: row.kind, from: row.fromSourceId, to: row.toSourceId, state: row.state });
    });
  }

  /**
   * A source's links, both ways, newest first. `ai` (#18): a never-send source is refused (409 ai_not_allowed), and
   * links to never-send sources are left out and counted.
   */
  async forSource(ctx: RequestContext, sourceId: string, query: z.output<typeof ListLinksQuery>, ai = false): Promise<{ items: LinkView[]; withheld: number }> {
    requireCapability(ctx.actor, 'read');
    const src = await findSource(this.db.orm, ctx.workspace.id, sourceId);
    if (ai) assertSourceReadableByAi(src);
    const rows = await this.db.orm.select().from(sourceLink).where(and(
      eq(sourceLink.workspaceId, ctx.workspace.id), or(eq(sourceLink.fromSourceId, sourceId), eq(sourceLink.toSourceId, sourceId)),
      query.state ? eq(sourceLink.state, query.state) : undefined,
    )).orderBy(sql`${sourceLink.createdAt} DESC`, sql`${sourceLink.id} DESC`);
    if (!ai) return { items: await this.views(this.db.orm, rows), withheld: 0 };
    const others = [...new Set(rows.map(r => (r.fromSourceId === sourceId ? r.toSourceId : r.fromSourceId)))];
    const allowed = new Set(others.length
      ? (await this.db.orm.select({ id: source.id }).from(source).where(and(inArray(source.id, others), eq(source.aiAllowed, true)))).map(s => s.id)
      : []);
    const kept = rows.filter(r => allowed.has(r.fromSourceId === sourceId ? r.toSourceId : r.fromSourceId));
    return { items: await this.views(this.db.orm, kept), withheld: rows.length - kept.length };
  }

  /**
   * The links of several sources, each link once, newest first (`GET /v1/links?sourceIds=`): one query for a page that
   * shows the links of many sources. Ids not in the workspace are left out. `ai` (#18): never-send sources are left out,
   * and so are links to never-send sources, counted.
   */
  async forSources(ctx: RequestContext, sourceIds: string[], query: { state?: 'suggested' | 'confirmed' | 'rejected' }, ai = false): Promise<{ items: LinkView[]; withheld: number }> {
    requireCapability(ctx.actor, 'read');
    const known = await this.db.orm.select({ id: source.id, aiAllowed: source.aiAllowed }).from(source)
      .where(and(eq(source.workspaceId, ctx.workspace.id), inArray(source.id, sourceIds)));
    const ids = known.filter(k => !ai || k.aiAllowed).map(k => k.id);
    if (!ids.length) return { items: [], withheld: 0 };
    const rows = await this.db.orm.select().from(sourceLink).where(and(
      eq(sourceLink.workspaceId, ctx.workspace.id), or(inArray(sourceLink.fromSourceId, ids), inArray(sourceLink.toSourceId, ids)),
      query.state ? eq(sourceLink.state, query.state) : undefined,
    )).orderBy(sql`${sourceLink.createdAt} DESC`, sql`${sourceLink.id} DESC`);
    if (!ai) return { items: await this.views(this.db.orm, rows), withheld: 0 };
    const ends = [...new Set(rows.flatMap(r => [r.fromSourceId, r.toSourceId]))];
    const allowed = new Set(ends.length
      ? (await this.db.orm.select({ id: source.id }).from(source).where(and(inArray(source.id, ends), eq(source.aiAllowed, true)))).map(s => s.id)
      : []);
    const kept = rows.filter(r => allowed.has(r.fromSourceId) && allowed.has(r.toSourceId));
    return { items: await this.views(this.db.orm, kept), withheld: rows.length - kept.length };
  }

  /** Recognition on arrival: "same as" suggestions for the same normalised text (level 2) or the same identifiers (level 5). */
  private async suggestOnArrival(ctx: RequestContext, sourceId: string): Promise<void> {
    const matches = await this.recognition.sameAs(this.db.orm, ctx.workspace.id, sourceId);
    if (!matches.length) return;
    await this.db.orm.transaction(async tx => {
      const rows = matches.map(m => {
        const { from, to } = ordered('same_as', sourceId, m.sourceId);
        return {
          id: newId(), workspaceId: ctx.workspace.id, fromSourceId: from, toSourceId: to, kind: 'same_as' as const, madeBy: 'recognition' as const,
          madeByActorId: ctx.actor.id, state: 'suggested' as const, basis: { level: m.level, ...(m.identifiers ? { identifiers: m.identifiers } : {}) },
        };
      });
      const made = await tx.insert(sourceLink).values(rows).onConflictDoNothing().returning({ id: sourceLink.id });
      if (made.length) await audit(tx, ctx, 'link.suggested', 'source', sourceId, { by: 'recognition', links: made.map(m => m.id) });
    });
  }
}
