// ADR-0029: a meeting becomes one source of kind `import`, from another tool's transcript or from a recording sent part
// by part. The sound itself is never stored. Decisions are only ever proposed, as candidates a person confirms.
import { Inject, Injectable } from '@nestjs/common';
import {
  MEETING_MAX_PROPOSALS, type MeetingProposalsResponse, type MeetingRecordingPartRequest, type MeetingRecordingPartResponse,
  type MeetingStatus, type MeetingTranscriptRequest, type MeetingTranscriptResponse,
} from '@poii/contracts';
import { and, desc, eq } from 'drizzle-orm';
import { transcribePart, transcriptionOff, transcriptionPrice } from '../../ai/transcription.js';
import { requireCapability } from '../../authorization/authorization.js';
import { AppError, badRequest, conflict } from '../../common/errors.js';
import type { RequestContext } from '../../common/request-context.js';
import { AI_TRANSCRIPTION_PORT, DB, SETTINGS } from '../../common/tokens.js';
import { sha256Hex } from '../../common/util.js';
import type { Settings } from '../../config.js';
import type { Db } from '../../db/client.js';
import { recordEvidence, source, sourceRevision, sourceTombstone } from '../../db/schema/index.js';
import { readMessageBlocks } from '../../domain/conversation-import/index.js';
import { cleanText } from '../../domain/conversation-import/shared.js';
import { decisionSentences } from '../../domain/meeting-transcript/decisions.js';
import { parseTranscript } from '../../domain/meeting-transcript/parse.js';
import { meetingBlock, meetingHeader, NO_SPEECH, renderMeeting } from '../../domain/meeting-transcript/render.js';
import type { TranscriptionPort } from '../../ports/ai-transcription.js';
import { RecordsService } from '../records/records.service.js';
import { SourcesService } from '../sources/sources.service.js';

type CreateSourceInput = Parameters<SourcesService['create']>[1];

export const MEETING_TRANSCRIPT = 'meeting-transcript';
export const MEETING_RECORDING = 'meeting-recording';

const SPOKEN_BY = { user: { statedRole: 'unknown', note: 'Speaker names are the transcript\'s. A statement is somebody\'s own only where a person says so on a record.' } };

@Injectable()
export class MeetingsService {
  /** Meetings with a part on its way: a second copy of a part must not be paid for twice. */
  private readonly busy = new Set<string>();

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(SETTINGS) private readonly settings: Settings,
    @Inject(AI_TRANSCRIPTION_PORT) private readonly port: TranscriptionPort | null,
    @Inject(SourcesService) private readonly sources: SourcesService,
    @Inject(RecordsService) private readonly records: RecordsService,
  ) {}

  status(): MeetingStatus {
    const port = this.port;
    return {
      recording: {
        available: port !== null,
        reason: port ? null : transcriptionOff(this.settings) ?? 'Recording is not available.',
        provider: port ? 'openai' : null,
        model: port?.model ?? null,
        usdPerHour: port ? (transcriptionPrice(port.provider, port.model)! * 3600) / 1_000_000 : null,
        maxMinutes: this.settings.ai.transcription.maxMinutes,
      },
    };
  }

  async importTranscript(ctx: RequestContext, input: MeetingTranscriptRequest): Promise<MeetingTranscriptResponse> {
    requireCapability(ctx.actor, 'propose');
    const { format, utterances } = parseTranscript(input.content);
    if (!utterances.length) throw badRequest('empty_transcript', 'This transcript holds no spoken text');
    const content = renderMeeting(input.title,
      `Meeting transcript, brought in from a file made by another tool. Speakers are named as that tool named them.${input.startedAt ? ` Started ${new Date(input.startedAt).toISOString()}.` : ''}`,
      utterances, input.startedAt ?? null);
    const { view, created } = await this.sources.create(ctx, {
      title: `Meeting · ${input.title}`,
      kind: 'import' as CreateSourceInput['kind'],
      content,
      mediaType: 'text/markdown',
      ...(input.fileName ? { fileName: input.fileName } : {}),
      origin: { importedFrom: MEETING_TRANSCRIPT, transcriptFormat: format, meetingStartedAt: input.startedAt ?? null, attribution: SPOKEN_BY },
      originKey: `${MEETING_TRANSCRIPT}:${sha256Hex(input.content)}`,
      aiAllowed: input.aiAllowed,
    });
    const proposals = created && input.proposeDecisions ? await this.propose(ctx, view.id) : { proposed: 0, decisionSentences: 0 };
    return {
      outcome: created ? 'created' : 'unchanged', sourceId: view.id, format, passageCount: utterances.length,
      speakers: [...new Set(utterances.flatMap(u => u.speaker ?? []))].slice(0, 100), ...proposals,
    };
  }

  async addPart(ctx: RequestContext, input: MeetingRecordingPartRequest): Promise<MeetingRecordingPartResponse> {
    requireCapability(ctx.actor, 'propose');
    requireCapability(ctx.actor, 'ai_execute');
    if (!this.port) throw new AppError(503, 'ai_disabled', this.status().recording.reason!);
    if (input.provider !== this.port.provider) throw conflict('provider_changed', 'The provider for recordings has changed; open the page again');
    const lock = `${ctx.workspace.id}:${input.meetingId}`;
    if (this.busy.has(lock)) throw conflict('part_in_progress', 'A part of this recording is still being turned into text');
    this.busy.add(lock);
    try {
      return await this.transcribeAndAdd(ctx, input, this.port);
    } finally {
      this.busy.delete(lock);
    }
  }

  private async transcribeAndAdd(ctx: RequestContext, input: MeetingRecordingPartRequest, port: TranscriptionPort): Promise<MeetingRecordingPartResponse> {
    const originKey = `${MEETING_RECORDING}:${input.meetingId}`;
    const held = await this.held(ctx, originKey);
    if (held && held.createdByActorId !== ctx.actor.id) throw conflict('not_your_recording', 'Only the person recording a meeting adds to it');
    if (!held) {
      const deleted = await this.db.orm.select({ id: sourceTombstone.id }).from(sourceTombstone)
        .where(and(eq(sourceTombstone.workspaceId, ctx.workspace.id), eq(sourceTombstone.originKey, originKey))).limit(1);
      if (deleted.length) throw conflict('meeting_deleted', 'This meeting was deleted in POII; nothing more is added to it');
    }
    const blocks = held ? readMessageBlocks(held.text) : [];
    const already = blocks[input.part - 1];
    if (held && already) {
      const said = held.text.slice(already.startChar, already.endChar).split('\n').slice(2).map(l => l.replace(/^> ?/, '')).join('\n');
      return { outcome: 'already_added', sourceId: held.sourceId, part: input.part, text: said === NO_SPEECH ? '' : said, costUsd: null };
    }
    if (input.part !== blocks.length + 1) {
      throw conflict('part_out_of_order', `Part ${blocks.length + 1} comes next`, { next: blocks.length + 1 });
    }
    const { text, costUsd } = await transcribePart(this.db, this.settings, port, ctx, input.meetingId, Buffer.from(input.audioBase64, 'base64'));
    const said = cleanText(text);
    const block = meetingBlock(input.part, { speaker: null, offsetMs: input.offsetMs, text: said || NO_SPEECH }, input.startedAt);
    let sourceId: string;
    if (held) {
      sourceId = held.sourceId;
      await this.sources.addRevision(ctx, sourceId, { content: held.text + block, note: `Part ${input.part} of the recording` });
    } else {
      const { view } = await this.sources.create(ctx, {
        title: `Meeting · ${input.title}`,
        kind: 'import' as CreateSourceInput['kind'],
        content: meetingHeader(input.title, `Meeting recorded in POII. Started ${new Date(input.startedAt).toISOString()}. Turned into text by ${port.model} (${port.provider}), which can mishear; it does not say who spoke. The sound was not kept. Recording ${input.meetingId}.`) + block,
        mediaType: 'text/markdown',
        origin: {
          importedFrom: MEETING_RECORDING, meetingId: input.meetingId, meetingStartedAt: input.startedAt, transcribedBy: { provider: port.provider, model: port.model },
          noticeGivenBy: ctx.actor.id, attribution: SPOKEN_BY,
        },
        originKey,
        aiAllowed: input.aiAllowed,
      });
      sourceId = view.id;
    }
    return { outcome: 'added', sourceId, part: input.part, text: said, costUsd };
  }

  /** The decision sentences of a meeting, as candidates: each once, at most MEETING_MAX_PROPOSALS a time. */
  async propose(ctx: RequestContext, sourceId: string): Promise<MeetingProposalsResponse> {
    requireCapability(ctx.actor, 'propose');
    const detail = await this.sources.get(ctx, sourceId);
    if (detail.origin.importedFrom !== MEETING_TRANSCRIPT && detail.origin.importedFrom !== MEETING_RECORDING) {
      throw badRequest('not_a_meeting', 'This source is not a meeting');
    }
    const sentences = decisionSentences(detail.currentRevision.contentText);
    const quoted = new Set((await this.db.orm.select({ locator: recordEvidence.locator }).from(recordEvidence)
      .where(eq(recordEvidence.sourceId, sourceId))).map(e => (e.locator as { excerpt?: string }).excerpt));
    const fresh = sentences.filter(s => !quoted.has(s.text)).slice(0, MEETING_MAX_PROPOSALS);
    for (const s of fresh) {
      await this.records.create(ctx, {
        kind: 'decision', title: s.text.length > 200 ? `${s.text.slice(0, 199).trimEnd()}…` : s.text,
        body: `Said in the meeting by: ${s.speaker}. Proposed because of its wording; nobody has confirmed it.`,
        lifecycleStatus: 'proposed', statedRole: 'unknown', statementMode: 'quoted',
        evidence: [{ sourceId, startChar: s.startChar, endChar: s.endChar, role: 'primary' }],
      });
    }
    return { proposed: fresh.length, decisionSentences: sentences.length };
  }

  private async held(ctx: RequestContext, originKey: string) {
    return (await this.db.orm.select({ sourceId: source.id, createdByActorId: source.createdByActorId, text: sourceRevision.contentText })
      .from(source).innerJoin(sourceRevision, eq(sourceRevision.sourceId, source.id))
      .where(and(eq(source.workspaceId, ctx.workspace.id), eq(source.originKey, originKey)))
      .orderBy(desc(sourceRevision.revisionNo)).limit(1))[0] ?? null;
  }
}
