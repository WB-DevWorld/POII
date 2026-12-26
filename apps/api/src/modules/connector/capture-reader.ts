// What the Reader says of a chat saved from a connected tool (ADR-0026 §2): how faithful its words are, and the messages
// saved but not in its readable copy yet. One query, for `GET /v1/sources/:id/reader`. Counts and times only: a waiting
// message's text is read by nothing but the settler.
import type { ReaderContextResponse } from '@poii/contracts';
import { and, count, eq } from 'drizzle-orm';
import type { Exec } from '../../db/types.js';
import { captureChat, captureMessage } from '../../db/schema/index.js';
import { settlesBy } from './capture.service.js';

export async function savedChatOf(exec: Exec, workspaceId: string, sourceId: string, savingOn: boolean): Promise<ReaderContextResponse['savedChat']> {
  const row = (await exec.select({
    id: captureChat.id, fidelity: captureChat.fidelity, createdAt: captureChat.createdAt, lastMessageAt: captureChat.lastMessageAt, lastSettledAt: captureChat.lastSettledAt,
    waiting: count(captureMessage.id),
  }).from(captureChat)
    .leftJoin(captureMessage, and(eq(captureMessage.chatId, captureChat.id), eq(captureMessage.state, 'waiting')))
    .where(and(eq(captureChat.workspaceId, workspaceId), eq(captureChat.sourceId, sourceId)))
    .groupBy(captureChat.id))[0];
  if (!row) return null;
  return {
    id: row.id,
    fidelity: row.fidelity as 'exact' | 'retold',
    waiting: row.waiting,
    settlesBy: row.waiting && savingOn ? settlesBy(row).toISOString() : null,
  };
}
