// ADR-0029: chats found on a person's computer become sources, through the same importers a person uses by hand. Exported
// ChatGPT and Claude chats go through the conversation importer; Claude Code sessions become the source the hook would
// have made (same origin key and text), so the two never make a session twice.
import { Inject, Injectable } from '@nestjs/common';
import {
  PAST_CHATS_MAX_RUNS, type ConversationImportResult, type PastChatOutcome, type PastChatSession, type PastChatsRequest,
  type PastChatsResponse, type PastChatsRuns,
} from '@poii/contracts';
import { and, desc, eq } from 'drizzle-orm';
import { requireCapability } from '../../authorization/authorization.js';
import { audit } from '../../common/audit.js';
import { AppError } from '../../common/errors.js';
import type { RequestContext } from '../../common/request-context.js';
import { DB } from '../../common/tokens.js';
import type { Db } from '../../db/client.js';
import { auditEvent, source, sourceTombstone } from '../../db/schema/index.js';
import { ExportShapeError, parseConversationExport, type ParsedConversation } from '../../domain/conversation-import/index.js';
import { ImportsService } from '../imports/imports.service.js';
import { SourcesService } from '../sources/sources.service.js';

type Result = PastChatsResponse['results'][number];
type RunDetails = Pick<PastChatsRuns['runs'][number], 'tool' | 'counts'>;

const RECEIVED = 'past_chats.received';
/** The hook's text format whose quoted lines cannot forge a speaker (docs/claude-code-hook.md). */
const HOOK_TEXT_FORMAT = 2;
const OUTCOMES: Record<ConversationImportResult['outcome'], PastChatOutcome> = {
  created: 'created', revised: 'revised', unchanged: 'unchanged', older_revision: 'older', deleted_skipped: 'deleted_skipped',
  duplicate_content: 'duplicate_content',
};

@Injectable()
export class PastChatsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ImportsService) private readonly imports: ImportsService,
    @Inject(SourcesService) private readonly sources: SourcesService,
  ) {}

  async receive(ctx: RequestContext, input: PastChatsRequest): Promise<PastChatsResponse> {
    requireCapability(ctx.actor, 'propose');
    const results: Result[] = [];
    if (input.tool === 'claude_code') {
      for (const session of input.sessions) results.push(await this.addSession(ctx, session, input.aiAllowed));
    } else {
      const read = input.conversations.map(raw => readConversation(raw, input.tool));
      const imported = await this.imports.importParsed(ctx, input.tool, read.filter(c => c !== null), {
        aiAllowed: input.aiAllowed, ...(input.fileName ? { fileName: input.fileName } : {}),
      });
      const next = imported.values();
      for (const conversation of read) {
        const result = conversation && next.next().value;
        results.push(result ? { outcome: OUTCOMES[result.outcome], sourceId: result.sourceId } : { outcome: 'unreadable', sourceId: null });
      }
    }
    const counts: RunDetails['counts'] = {};
    for (const { outcome } of results) counts[outcome] = (counts[outcome] ?? 0) + 1;
    await audit(this.db.orm, ctx, RECEIVED, 'import', null, { tool: input.tool, counts } satisfies RunDetails);
    return { results };
  }

  async runs(ctx: RequestContext): Promise<PastChatsRuns> {
    requireCapability(ctx.actor, 'read');
    const rows = await this.db.orm.select({ at: auditEvent.at, details: auditEvent.details }).from(auditEvent)
      .where(and(eq(auditEvent.workspaceId, ctx.workspace.id), eq(auditEvent.targetType, 'import'), eq(auditEvent.action, RECEIVED)))
      .orderBy(desc(auditEvent.at)).limit(PAST_CHATS_MAX_RUNS);
    return { runs: rows.map(row => ({ at: row.at.toISOString(), ...(row.details as RunDetails) })) };
  }

  private async addSession(ctx: RequestContext, session: PastChatSession, aiAllowed: boolean): Promise<Result> {
    const originKey = `claude-code:${session.sessionId}`;
    const ofKey = <T extends typeof source | typeof sourceTombstone>(table: T) =>
      and(eq(table.workspaceId, ctx.workspace.id), eq(table.originKey, originKey));
    const held = (await this.db.orm.select({ id: source.id }).from(source).where(ofKey(source)).limit(1))[0];
    if (!held && (await this.db.orm.select({ id: sourceTombstone.id }).from(sourceTombstone).where(ofKey(sourceTombstone)).limit(1)).length) {
      return { outcome: 'deleted_skipped', sourceId: null };
    }
    const { view, created, arrivalId } = await this.sources.create(ctx, {
      title: `Claude Code session ${session.sessionId.slice(0, 8)} (${session.projectName})`,
      kind: 'paste', content: session.content, mediaType: 'text/plain', aiAllowed, originKey,
      origin: {
        importedFrom: 'claude-code-hook', textFormat: HOOK_TEXT_FORMAT, sessionId: session.sessionId, cwd: session.projectName,
        capturedAt: new Date().toISOString(), hookEvent: 'past-chats', captured: session.captured,
        attribution: {
          assistant: { actorKind: 'ai_assistant', actorName: 'Claude Code (hook)', actorId: null },
          user: { statedRole: 'unknown', note: "Prompts become the owner's own words only when the owner confirms a record citing them." },
        },
        messages: session.messages, redaction: session.redaction,
      },
    });
    const result = (outcome: PastChatOutcome): Result => ({ outcome, sourceId: view.id });
    if (created) return result('created');
    if (view.originKey !== originKey) return result('duplicate_content');
    if (view.origin.textFormat !== HOOK_TEXT_FORMAT) return result('left_to_hook');
    // The hook may already hold more of this session than the script read.
    if (view.currentRevision.byteLength > Buffer.byteLength(session.content)) return result('older');
    try {
      const { created: revised } = await this.sources.addRevision(ctx, view.id, { content: session.content, note: 'Read from Claude Code by the past-chats script' }, { arrivalId });
      return result(revised ? 'revised' : 'unchanged');
    } catch (error) {
      if (error instanceof AppError && error.code === 'revision_content_exists') return result('older');
      throw error;
    }
  }
}

function readConversation(raw: unknown, tool: 'chatgpt' | 'claude'): ParsedConversation | null {
  try {
    const parsed = parseConversationExport([raw]);
    return parsed.provider === tool ? parsed.conversations[0] ?? null : null;
  } catch (error) {
    if (error instanceof ExportShapeError) return null;
    throw error;
  }
}
