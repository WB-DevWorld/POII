// Group proposals and votes (owner request 2026-12-23). A person with authority puts a record waiting for review to a
// vote; the people who can confirm vote agree, disagree or abstain, with a reason, and may change their vote while it
// is open. A vote never confirms or rejects the record: confirming stays an approval by one person with authority
// (ADR-0005), and the result is shown beside it. Registered only while POII_VOTES_ENABLED=true (app.module.ts).
import { Inject, Injectable } from '@nestjs/common';
import type { CastVoteRequest, ListPollsQuery, OpenPollRequest, PollView, PollsResponse, VoteView } from '@poii/contracts';
import { and, desc, eq, gt, inArray, isNull, lte, or, sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import { approvalAuthority, requireCapability } from '../../authorization/authorization.js';
import { audit } from '../../common/audit.js';
import { AppError, badRequest, conflict, notFound } from '../../common/errors.js';
import type { RequestContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import { iso, newId } from '../../common/util.js';
import type { Db } from '../../db/client.js';
import { actor, record, recordPoll, recordPollVote } from '../../db/schema/index.js';
import type { Exec } from '../../db/types.js';
import { actorNames, findRecord } from '../records/records.repository.js';

type OpenPoll = z.output<typeof OpenPollRequest>;
type CastVote = z.output<typeof CastVoteRequest>;
type ListPolls = z.output<typeof ListPollsQuery>;

/** At most this many votes are listed on a poll (one per person who can confirm). */
const VOTES_LISTED = 100;

const isOpen = (now: Date): SQL => and(isNull(recordPoll.closedAt), or(isNull(recordPoll.closesAt), gt(recordPoll.closesAt, now)))!;
const isClosed = (now: Date): SQL => or(sql`${recordPoll.closedAt} IS NOT NULL`, lte(recordPoll.closesAt, now))!;

function authorityOf(ctx: RequestContext) {
  const authority = approvalAuthority(ctx.actor);
  if (!authority) throw new AppError(403, 'authority_required', 'Voting needs the authority to confirm records');
  return authority;
}

@Injectable()
export class VotesService {
  constructor(@Inject(DB) private readonly db: Db) {}

  async open(ctx: RequestContext, recordId: string, input: OpenPoll, now = new Date()): Promise<PollView> {
    requireCapability(ctx.actor, 'confirm');
    authorityOf(ctx);
    if (input.closesAt && new Date(input.closesAt).getTime() <= now.getTime()) throw badRequest('closes_in_past', 'A vote must close in the future');
    const id = newId();
    await this.db.orm.transaction(async tx => {
      const row = await findRecord(tx, ctx.workspace.id, recordId, true);
      if (row.reviewState !== 'candidate') {
        throw conflict('record_not_waiting', 'Only a record waiting for review can be put to a vote');
      }
      // A vote whose closing time has passed still holds the one open slot until it is closed: close it now.
      await tx.update(recordPoll).set({ closedAt: now }).where(and(eq(recordPoll.recordId, recordId), isNull(recordPoll.closedAt), lte(recordPoll.closesAt, now)));
      const existing = await tx.select({ id: recordPoll.id }).from(recordPoll).where(and(eq(recordPoll.recordId, recordId), isNull(recordPoll.closedAt)));
      if (existing.length) throw conflict('vote_already_open', 'This record is already being voted on', { pollId: existing[0]!.id });
      await tx.insert(recordPoll).values({
        id, workspaceId: ctx.workspace.id, recordId, createdByActorId: ctx.actor.id, openedAt: now,
        question: input.question || null, closesAt: input.closesAt ? new Date(input.closesAt) : null,
      });
      await audit(tx, ctx, 'poll.opened', 'record', recordId, { pollId: id, closesAt: input.closesAt });
    });
    return this.get(ctx, id, now);
  }

  async vote(ctx: RequestContext, pollId: string, input: CastVote, now = new Date()): Promise<PollView> {
    requireCapability(ctx.actor, 'confirm');
    const authority = authorityOf(ctx);
    await this.db.orm.transaction(async tx => {
      const poll = await this.findPoll(tx, ctx.workspace.id, pollId, true);
      if (!this.openAt(poll, now)) throw conflict('vote_closed', 'This vote is closed');
      await tx.insert(recordPollVote).values({
        id: newId(), workspaceId: ctx.workspace.id, pollId, actorId: ctx.actor.id, authority, choice: input.choice, reason: input.reason || null, castAt: now,
      }).onConflictDoUpdate({
        target: [recordPollVote.pollId, recordPollVote.actorId],
        set: { choice: input.choice, reason: input.reason || null, castAt: now, authority },
      });
      await audit(tx, ctx, 'poll.voted', 'record', poll.recordId, { pollId, choice: input.choice });
    });
    return this.get(ctx, pollId, now);
  }

  async close(ctx: RequestContext, pollId: string, now = new Date()): Promise<PollView> {
    requireCapability(ctx.actor, 'confirm');
    authorityOf(ctx);
    await this.db.orm.transaction(async tx => {
      const poll = await this.findPoll(tx, ctx.workspace.id, pollId, true);
      if (poll.closedAt) throw conflict('vote_closed', 'This vote is already closed');
      await tx.update(recordPoll).set({ closedAt: now, closedByActorId: ctx.actor.id }).where(eq(recordPoll.id, pollId));
      await audit(tx, ctx, 'poll.closed', 'record', poll.recordId, { pollId });
    });
    return this.get(ctx, pollId, now);
  }

  async get(ctx: RequestContext, pollId: string, now = new Date()): Promise<PollView> {
    requireCapability(ctx.actor, 'read');
    const views = await this.views(this.db.orm, ctx, and(eq(recordPoll.workspaceId, ctx.workspace.id), eq(recordPoll.id, pollId))!, 1, 0, now);
    if (!views.length) throw notFound('Vote');
    return views[0]!;
  }

  /** Open or closed votes, newest first: three queries whatever the page (polls, their votes, names). */
  async list(ctx: RequestContext, query: ListPolls, now = new Date()): Promise<PollsResponse> {
    requireCapability(ctx.actor, 'read');
    const where = and(
      eq(recordPoll.workspaceId, ctx.workspace.id),
      query.recordId ? eq(recordPoll.recordId, query.recordId) : undefined,
      query.state === 'open' ? isOpen(now) : isClosed(now),
    )!;
    const [items, totals] = await Promise.all([
      this.views(this.db.orm, ctx, where, query.limit, query.offset, now),
      this.db.orm.select({ n: sql<number>`count(*)::int` }).from(recordPoll).where(where),
    ]);
    return { items, total: totals[0]?.n ?? 0, limit: query.limit, offset: query.offset };
  }

  private openAt(poll: typeof recordPoll.$inferSelect, now: Date): boolean {
    return !poll.closedAt && (!poll.closesAt || poll.closesAt.getTime() > now.getTime());
  }

  private async findPoll(exec: Exec, workspaceId: string, id: string, lock = false) {
    const q = exec.select().from(recordPoll).where(and(eq(recordPoll.id, id), eq(recordPoll.workspaceId, workspaceId)));
    const row = (await (lock ? q.for('update') : q))[0];
    if (!row) throw notFound('Vote');
    return row;
  }

  private async views(exec: Exec, ctx: RequestContext, where: SQL, limit: number, offset: number, now: Date): Promise<PollView[]> {
    const polls = await exec.select({ p: recordPoll, r: { id: record.id, kind: record.kind, title: record.title, reviewState: record.reviewState } })
      .from(recordPoll).innerJoin(record, eq(record.id, recordPoll.recordId))
      .where(where).orderBy(desc(recordPoll.openedAt), desc(recordPoll.id)).limit(limit).offset(offset);
    if (!polls.length) return [];
    const ids = polls.map(p => p.p.id);
    const votes = await exec.select({ v: recordPollVote, name: actor.displayName }).from(recordPollVote)
      .innerJoin(actor, eq(actor.id, recordPollVote.actorId))
      .where(inArray(recordPollVote.pollId, ids)).orderBy(recordPollVote.castAt, recordPollVote.id);
    const names = await actorNames(exec, polls.map(p => p.p.createdByActorId));
    return polls.map(({ p, r }) => {
      const mine = votes.filter(v => v.v.pollId === p.id);
      const tally = { agree: 0, disagree: 0, abstain: 0 };
      for (const v of mine) tally[v.v.choice]++;
      const list: VoteView[] = mine.slice(0, VOTES_LISTED).map(({ v, name }) => ({
        actorId: v.actorId, displayName: name, authority: v.authority, choice: v.choice, reason: v.reason, castAt: iso(v.castAt)!,
      }));
      return {
        id: p.id, record: r, question: p.question, openedByActorId: p.createdByActorId, openedByDisplayName: names.get(p.createdByActorId) ?? '',
        openedAt: iso(p.openedAt)!, closesAt: iso(p.closesAt), open: this.openAt(p, now),
        closedAt: iso(p.closedAt) ?? (p.closesAt && p.closesAt.getTime() <= now.getTime() ? iso(p.closesAt) : null),
        tally, votes: list, myChoice: mine.find(v => v.v.actorId === ctx.actor.id)?.v.choice ?? null,
      };
    });
  }
}
