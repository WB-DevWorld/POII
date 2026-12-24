// Meetings (ADR-0029): a transcript made by another tool, or a recording POII has transcribed, becomes a source.
// Every /v1/meetings path answers 404 unless POII_MEETINGS_ENABLED=true.
import { z } from 'zod';

const Id = z.uuid();
const IsoTime = z.iso.datetime({ offset: true });

/** The longest transcript text taken in, in characters: far beyond a day of talk. */
export const MEETING_TRANSCRIPT_MAX_CHARS = 5_000_000;
/** At most this many candidates are proposed from one transcript; the answer says when more sentences matched. */
export const MEETING_MAX_PROPOSALS = 20;

export const meetingTranscriptFormats = ['webvtt', 'srt', 'speaker_lines', 'plain'] as const;
export const MeetingTranscriptFormat = z.enum(meetingTranscriptFormats);
export type MeetingTranscriptFormat = z.infer<typeof MeetingTranscriptFormat>;

/** `POST /v1/meetings/transcripts` (`propose`). */
export const MeetingTranscriptRequest = z.object({
  title: z.string().trim().min(1).max(400),
  /** The transcript file's text as the other tool wrote it: .vtt, .srt, or text with speaker names. */
  content: z.string().min(1).max(MEETING_TRANSCRIPT_MAX_CHARS),
  fileName: z.string().max(500).optional(),
  /** When the meeting started, if the person knows it. Never guessed: without it no line gets a clock time. */
  startedAt: IsoTime.optional(),
  aiAllowed: z.boolean().default(true),
  /** Also propose a candidate for each sentence that words a decision. A fixed rule, no AI; a person confirms each. */
  proposeDecisions: z.boolean().default(false),
});
export type MeetingTranscriptRequest = z.infer<typeof MeetingTranscriptRequest>;

export const MeetingTranscriptResponse = z.object({
  /** `created`, or `unchanged` when POII already held this transcript (nothing is proposed again). */
  outcome: z.enum(['created', 'unchanged']),
  sourceId: Id,
  format: MeetingTranscriptFormat,
  speakers: z.array(z.string()).max(100),
  passageCount: z.number().int().nonnegative(),
  /** Candidates made, and the sentences that worded a decision in all. */
  proposed: z.number().int().nonnegative(),
  decisionSentences: z.number().int().nonnegative(),
});
export type MeetingTranscriptResponse = z.infer<typeof MeetingTranscriptResponse>;

/** One recorded part is mono 16-bit PCM WAV at 16 kHz, so its length in bytes is its length in time. */
export const MEETING_AUDIO_SAMPLE_RATE = 16_000;
export const MEETING_AUDIO_MAX_PART_SECONDS = 300;
const MAX_PART_BASE64 = Math.ceil((MEETING_AUDIO_MAX_PART_SECONDS * MEETING_AUDIO_SAMPLE_RATE * 2 + 44) / 3) * 4;

/** `GET /v1/meetings/status` (`read`): whether recordings can be transcribed, by whom and at what cost. */
export const MeetingStatus = z.object({
  recording: z.object({
    available: z.boolean(),
    /** Why not, in plain words, when it is not available. */
    reason: z.string().nullable(),
    provider: z.enum(['openai']).nullable(),
    model: z.string().nullable(),
    usdPerHour: z.number().nullable(),
    maxMinutes: z.number().int().positive(),
  }),
});
export type MeetingStatus = z.infer<typeof MeetingStatus>;

/** `POST /v1/meetings/recordings/parts` (`propose` and `ai_execute`): one part of a recording, in order. */
export const MeetingRecordingPartRequest = z.object({
  /** Made by the browser when recording starts; every part of one meeting carries it. */
  meetingId: Id,
  title: z.string().trim().min(1).max(400),
  startedAt: IsoTime,
  /** 1, 2, 3 … A part sent again is answered without being transcribed again. */
  part: z.number().int().positive().max(10_000),
  /** Where this part begins, counted from the start of the recording. */
  offsetMs: z.number().int().nonnegative().max(86_400_000),
  audioBase64: z.string().min(1).max(MAX_PART_BASE64),
  aiAllowed: z.boolean(),
  /** The person says everyone recorded knows it, and that the sound goes to the provider named on the screen. */
  noticeGiven: z.literal(true),
  provider: z.enum(['openai']),
});
export type MeetingRecordingPartRequest = z.infer<typeof MeetingRecordingPartRequest>;

export const MeetingRecordingPartResponse = z.object({
  outcome: z.enum(['added', 'already_added']),
  sourceId: Id,
  part: z.number().int().positive(),
  /** What was heard; empty when no speech was. */
  text: z.string(),
  /** What this part cost, in USD; null when it was already added. */
  costUsd: z.number().nullable(),
});
export type MeetingRecordingPartResponse = z.infer<typeof MeetingRecordingPartResponse>;

/** `POST /v1/meetings/:sourceId/proposals` (`propose`): the decision sentences of a finished recording, as candidates. */
export const MeetingProposalsResponse = z.object({
  proposed: z.number().int().nonnegative(),
  decisionSentences: z.number().int().nonnegative(),
});
export type MeetingProposalsResponse = z.infer<typeof MeetingProposalsResponse>;
