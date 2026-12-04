// ADR-0020 §8: an Ask POII chat holding an answer withheld from AI, made through the HTTP API only (no mocks, no flags
// written by hand). A pasted source holds an unusual word; a chat asks about it and POII answers without AI, so the
// source's passage is one of the answer's items; then the source is marked never send to AI. The answer is withheld,
// and the chat, by default (owner to confirm), counts as never send to AI as a whole: its `source.ai_allowed` is false.
// The tests of share links, the connector, AI-context search, context packs and organising use it to show they leave
// such a chat out with no change of their own.
import assert from 'node:assert/strict';
import type { Reply } from './helpers.js';

interface Http {
  get<T = any>(path: string, headers?: Record<string, string>): Promise<Reply<T>>;
  post<T = any>(path: string, body?: unknown, headers?: Record<string, string>): Promise<Reply<T>>;
  patch<T = any>(path: string, body: unknown, headers?: Record<string, string>): Promise<Reply<T>>;
}

/** Letters only, so that the words a chat searches for stay whole words. */
const letters = (tag: string) => tag.toLowerCase().replace(/[^a-z0-9]/g, '').replace(/[0-9]/g, d => 'ghijklmnop'[Number(d)]!);

export interface AnsweredChat {
  chatId: string;
  /** The pasted source the answer found; marking it never send to AI withholds the answer. */
  sourceId: string;
  /** In the source and in the chat's message. */
  word: string;
  /** Only in the chat's text (its message and POII's block), so a search for it can find nothing but the chat. */
  chatWord: string;
  /** The person's message, as it stands in the chat's text (after "> "). */
  message: string;
  /** The chat's newest text. */
  chatText: string;
}

/** A chat whose turn 1 POII answered without AI, drawing on a fresh allowed source. Nothing is withheld yet. */
export async function answeredChat(http: Http, tag: string): Promise<AnsweredChat> {
  const t = letters(tag);
  const word = `Ferrywort${t}`;
  const chatWord = `Quillmoth${t}`;
  const pasted = await http.post('/v1/sources', {
    title: `Ferry timetable ${tag}`, kind: 'paste', aiAllowed: true,
    content: `Ferry notes ${tag}\n\nThe ${word} timetable changes every spring, on the first Monday of April.\n`,
  });
  assert.equal(pasted.status, 201, JSON.stringify(pasted.body));
  const message = `When does the ${word} timetable change for ${chatWord}?`;
  const started = await http.post('/v1/chats', { message, scope: { kind: 'workspace' } });
  assert.equal(started.status, 201, JSON.stringify(started.body));
  const chatId = started.body.chatId as string;
  const sent = await http.post(`/v1/chats/${chatId}/turns/1/send`, { withoutAi: true });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  const turn = await http.get(`/v1/chats/${chatId}/turns/1`);
  assert.equal(turn.status, 200, JSON.stringify(turn.body));
  assert.ok((turn.body.items as Array<{ sourceId: string | null }>).some(i => i.sourceId === pasted.body.id), 'the answer drew on the pasted source');
  assert.equal(turn.body.answerAiAllowed, true);
  const chatSource = await http.get(`/v1/sources/${chatId}`);
  assert.equal(chatSource.status, 200, JSON.stringify(chatSource.body));
  assert.equal(chatSource.body.aiAllowed, true);
  return { chatId, sourceId: pasted.body.id, word, chatWord, message, chatText: chatSource.body.currentRevision.contentText };
}

/** Marks the answer's source never send to AI: the answer is withheld and the chat's kept flag goes false. */
export async function withholdAnswer(http: Http, fixture: AnsweredChat): Promise<void> {
  const marked = await http.patch(`/v1/sources/${fixture.sourceId}`, { aiAllowed: false });
  assert.equal(marked.status, 200, JSON.stringify(marked.body));
  const detail = await http.get(`/v1/chats/${fixture.chatId}`);
  assert.equal(detail.status, 200, JSON.stringify(detail.body));
  assert.equal(detail.body.turns.at(-1).answerAiAllowed, false, 'the answer is withheld');
  assert.equal(detail.body.aiAllowedRequested, true, 'the person did not mark the chat');
  assert.equal(detail.body.aiAllowed, false, 'a chat holding a withheld answer counts as never send to AI');
}

/** Allows the answer's source again: the answer and the chat come back. */
export async function allowAnswer(http: Http, fixture: AnsweredChat): Promise<void> {
  const allowed = await http.patch(`/v1/sources/${fixture.sourceId}`, { aiAllowed: true });
  assert.equal(allowed.status, 200, JSON.stringify(allowed.body));
  assert.equal((await http.get(`/v1/sources/${fixture.chatId}`)).body.aiAllowed, true);
}

/** A record (a candidate unless `confirm`) quoting the person's message in the chat's text. */
export async function recordQuotingChat(http: Http, fixture: AnsweredChat, title: string, confirm = true): Promise<string> {
  const startChar = fixture.chatText.indexOf(fixture.message);
  assert.ok(startChar >= 0);
  const made = await http.post('/v1/records', {
    kind: 'question', title, body: `${title}.`, statementMode: 'quoted', statedRole: 'owner',
    evidence: [{ sourceId: fixture.chatId, startChar, endChar: startChar + fixture.message.length, role: 'primary' }],
  });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  if (confirm) assert.equal((await http.post(`/v1/records/${made.body.id}/confirm`, {})).status, 200);
  return made.body.id as string;
}
