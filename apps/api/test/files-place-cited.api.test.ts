// ADR-0025 §3 and §7: the last three places a citation of a file travels without naming its place in PR 9 (where
// search, spans, records, packs and the MCP tools got it): a candidate an AI drafts (finding decisions, and an Ask POII
// proposal a person proposes), a share link (a record's story, a conversation with its marks, the current picture) and
// the agent-instructions export (AGENTS.md, CLAUDE.md). A text source has no place, and everything these answer for it
// is byte for byte what it was before: the snapshots below were taken on the base of this change and are compared with
// every UUID and time replaced by a placeholder, as in files-place.api.test.ts.
// MOCKED: provider traffic is the stub fetch from ai.helpers.ts (no live provider is called; the keys are fake).
// Everything else is real: HTTP, NestJS, the jobs, Drizzle, PostgreSQL, disclosure.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import {
  AgentInstructionsResponse, AiExecuteResponse, AiPreviewResponse, ChatCreatedResponse, ChatProposalSavedResponse, ChatTurnPreviewResponse,
  ChatTurnView, CreatedShareLinkResponse, RecordDetail, SharedItem,
} from '@poii/contracts';
import { createAiExecution } from '../src/ai/factory.js';
import { bodyOf } from '../src/domain/agent-instructions-export.js';
import { JobRunner } from '../src/jobs/job-runner.js';
import { startAiApi, stubFetch, type Recorded } from './ai.helpers.js';
import { client, createFreshDatabase, skipIntegration, span, type Client, type TestApi } from './helpers.js';

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const TIME = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/g;

/** The text with every UUID numbered in order of first appearance and every time replaced: what a snapshot compares. */
function normalised(text: string): string {
  const ids = new Map<string, string>();
  return text.replace(UUID, id => {
    if (!ids.has(id)) ids.set(id, `<id${ids.size + 1}>`);
    return ids.get(id)!;
  }).replace(TIME, '<time>');
}
const digest = (text: string) => createHash('sha256').update(normalised(text)).digest('hex');

/** A MOCKED Anthropic Messages answer holding `text`. */
function anthropicText(text: string): Recorded {
  return {
    _mocked: 'MOCKED: hand-written Anthropic Messages response for test/files-place-cited.api.test.ts',
    status: 200,
    body: {
      id: 'msg_mocked', type: 'message', role: 'assistant', model: 'mocked', content: [{ type: 'text', text }],
      stop_reason: 'end_turn', usage: { input_tokens: 400, output_tokens: 120, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    },
  };
}
/** The candidates a finding-decisions answer returns: each quotes the sent text, offsets as given. */
const candidatesAnswer = (candidates: Array<{ kind: string; title: string; quote: string; startChar: number; endChar: number }>) =>
  anthropicText(JSON.stringify({ candidates: candidates.map(c => ({ body: '', ...c })) }));

/** A guest's read of a share link (no session), from the path the owner was given once. */
async function guestRead(base: string, path: string): Promise<SharedItem> {
  const response = await fetch(`${base}/v1/shared/${path.slice('/s/'.length)}`, { headers: { accept: 'application/json' } });
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  return SharedItem.parse(body);
}

/** A share link of one item, made by the owner; its path (the secret) as the API gives it once. */
async function share(c: Client, body: Record<string, unknown>): Promise<string> {
  const made = await c.post('/v1/share-links', body);
  assert.equal(made.status, 201, made.status === 201 ? '' : JSON.stringify(made.body));
  return CreatedShareLinkResponse.parse(made.body).path;
}

/** Finding decisions on one source ("Ask every time"): preview, then execute with the MOCKED answer. */
async function findDecisions(c: Client, stub: ReturnType<typeof stubFetch>, sourceId: string, answer: Recorded) {
  const previewed = await c.post('/v1/ai/preview', { sourceId });
  assert.equal(previewed.status, 201, JSON.stringify(previewed.body));
  stub.enqueue(answer);
  const executed = await c.post('/v1/ai/execute', { previewId: AiPreviewResponse.parse(previewed.body).previewId });
  assert.equal(executed.status, 200, JSON.stringify(executed.body));
  const reply = AiExecuteResponse.parse(executed.body);
  assert.equal(reply.outcome, 'ok', JSON.stringify(reply));
  return reply;
}

/**
 * An Ask POII chat over the workspace, answered by the MOCKED provider with one proposal quoting `quote` in the passage
 * of `sourceId` that holds it, and that proposal proposed by the owner: the candidate's id.
 */
async function askAndPropose(api: TestApi, c: Client, stub: ReturnType<typeof stubFetch>, message: string, sourceId: string, text: string, quote: string) {
  const started = await c.post('/v1/chats', { message, scope: { kind: 'workspace' } });
  assert.equal(started.status, 201, JSON.stringify(started.body));
  const chatId = ChatCreatedResponse.parse(started.body).chatId;
  const previewed = await c.post(`/v1/chats/${chatId}/turns/1/preview`, {});
  assert.equal(previewed.status, 201, JSON.stringify(previewed.body));
  const p = ChatTurnPreviewResponse.parse(previewed.body);
  const key = p.items.find(i => i.kind === 'passage' && i.sourceId === sourceId && text.slice(i.startChar!, i.endChar!).includes(quote))?.key;
  assert.ok(key, JSON.stringify(p.items));
  stub.enqueue(anthropicText(JSON.stringify({
    coverage: 'answered',
    statements: [{ text: quote, citations: [{ item: key, quote }] }],
    proposals: [{ kind: 'fact', title: `Proposed: ${quote.slice(0, 40)}`, body: '', item: key, quote }],
  })));
  const sent = await c.post(`/v1/chats/${chatId}/turns/1/send`, { previewId: p.previewId });
  assert.equal(sent.status, 202, JSON.stringify(sent.body));
  await api.app.get(JobRunner).drain();
  const turn = ChatTurnView.parse((await c.get(`/v1/chats/${chatId}/turns/1`)).body);
  assert.equal(turn.state, 'answered', JSON.stringify(turn));
  assert.equal(turn.proposals.length, 1, JSON.stringify(turn.proposals));
  const proposed = await c.post(`/v1/chats/${chatId}/turns/1/proposals/1`, {});
  assert.equal(proposed.status, 201, JSON.stringify(proposed.body));
  return ChatProposalSavedResponse.parse(proposed.body).recordId;
}

/** The agent-instructions export, made now: its reply and AGENTS.md as served. */
async function agentInstructions(api: TestApi, c: Client) {
  const made = await c.post('/v1/exports/agent-instructions', {});
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const run = AgentInstructionsResponse.parse(made.body);
  const agents = await (await fetch(`${api.base}/v1/exports/${run.exportRunId}/files/AGENTS.md`)).text();
  return { run, agents };
}

describe('places, cited: a text source answers byte for byte as before (integration, MOCKED provider responses)', { skip: skipIntegration }, () => {
  let database: Awaited<ReturnType<typeof createFreshDatabase>>;
  let api: TestApi;
  let c: Client;
  const stub = stubFetch();
  const TEXT = 'Harbour notes\n\nThe invented crane order is signed.\n\nThe invented budget stays at 4.5 million.\n';
  const CRANE = 'The invented crane order is signed.';
  const BUDGET = 'The invented budget stays at 4.5 million.';
  let sourceId: string;
  let recordId: string;

  before(async () => {
    database = await createFreshDatabase();
    api = await startAiApi(database.url, (settings, db) => createAiExecution(settings, db, stub.fetch), { POII_AI_PROVIDER_DEFAULT: 'anthropic' });
    c = client(api.base);
    const s = await c.post('/v1/sources', { title: 'Harbour notes', kind: 'paste', content: TEXT });
    assert.equal(s.status, 201, JSON.stringify(s.body));
    sourceId = s.body.id;
    const r = await c.post('/v1/records', {
      kind: 'decision', title: 'The crane order is signed', statementMode: 'quoted', statedRole: 'owner',
      evidence: [{ sourceId, ...span(TEXT, CRANE), role: 'primary' }],
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    recordId = r.body.id;
    assert.equal((await c.post(`/v1/records/${recordId}/confirm`, {})).status, 200);
  });

  after(async () => {
    await api?.close();
    await database?.drop();
  });

  test('a candidate an AI drafts (finding decisions)', async () => {
    const reply = await findDecisions(c, stub, sourceId, candidatesAnswer([{ kind: 'fact', title: 'The budget stays', quote: BUDGET, ...span(TEXT, BUDGET) }]));
    assert.equal(reply.records.length, 1, JSON.stringify(reply));
    const detail = await c.get(`/v1/records/${reply.records[0]!.id}`);
    assert.equal(detail.status, 200, JSON.stringify(detail.body));
    assert.equal(normalised(JSON.stringify(detail.body.evidence)), SNAPSHOT_AI_EVIDENCE);
  });

  test('a candidate a person proposes from an Ask POII answer', async () => {
    const id = await askAndPropose(api, c, stub, 'What about the crane order?', sourceId, TEXT, CRANE);
    const detail = RecordDetail.parse((await c.get(`/v1/records/${id}`)).body);
    assert.equal(normalised(JSON.stringify(detail.evidence[0])), SNAPSHOT_ASK_EVIDENCE);
  });

  test('a share link: a record’s story, the conversation with its marks, the current picture', async () => {
    const story = await guestRead(api.base, await share(c, { kind: 'story', targetId: recordId }));
    assert.equal(normalised(JSON.stringify(story)), SNAPSHOT_SHARED_STORY);
    const conversation = await guestRead(api.base, await share(c, { kind: 'conversation', targetId: sourceId }));
    assert.equal(normalised(JSON.stringify(conversation)), SNAPSHOT_SHARED_CONVERSATION);
    const picture = await guestRead(api.base, await share(c, { kind: 'picture' }));
    assert.equal(normalised(JSON.stringify(picture)), SNAPSHOT_SHARED_PICTURE);
  });

  test('the agent-instructions export', async () => {
    const { run, agents } = await agentInstructions(api, c);
    assert.deepEqual(run.included.map(r => r.recordId), [recordId]);
    assert.equal(digest(bodyOf(agents)!), SNAPSHOT_AGENTS_BODY);
  });
});

// ----- snapshots, taken on the base of this change (before these places existed) -----------------------------------
const SNAPSHOT_AI_EVIDENCE = '[{"id":"<id1>","sourceId":"<id2>","originalSourceId":"<id2>","sourceTitle":"Harbour notes","revisionId":"<id3>","revisionNo":1,"locator":{"endChar":93,"endLine":5,"excerpt":"The invented budget stays at 4.5 million.","startChar":52,"startLine":5,"revisionId":"<id3>","excerptSha256":"3aae54ced924ba1d816cd1c8db531ec3859e20a9cf9374ab3de45b36ae3023f0"},"role":"primary","anchorResult":"exact","available":true,"sourceAiAllowed":true}]';
const SNAPSHOT_ASK_EVIDENCE = '{"id":"<id1>","sourceId":"<id2>","originalSourceId":"<id2>","sourceTitle":"Harbour notes","revisionId":"<id3>","revisionNo":1,"locator":{"revisionId":"<id3>","startChar":15,"endChar":50,"startLine":3,"endLine":3,"excerpt":"The invented crane order is signed.","excerptSha256":"5b91e8a45441f1b787544df7814d37122e4e2cd5c32fbbc76dca94a803b247a3"},"role":"primary","anchorResult":"exact","available":true,"sourceAiAllowed":true}';
const SNAPSHOT_SHARED_STORY = '{"kind":"story","expiresAt":"<time>","withheld":0,"record":{"kind":"decision","title":"The crane order is signed","reviewState":"confirmed","lifecycleStatus":"unknown","statedRole":"owner","statementMode":"quoted","statedByDisplayName":"Owner","recordedAt":"<time>","effectiveAt":null,"effectiveAtStatus":"unknown","observedAt":null,"observedAtStatus":"not_applicable","body":"","timeConflicts":null,"rejectedAt":null,"rejectionReason":null},"evidence":[{"sourceTitle":"Harbour notes","revisionNo":1,"role":"primary","anchorResult":"exact","available":true,"startLine":3,"endLine":3,"excerpt":"The invented crane order is signed."}],"approvals":[{"approvedByDisplayName":"Owner","authority":"owner","approvedAt":"<time>","note":null}],"versions":[{"versionNo":1,"changeKind":"create","changedByDisplayName":"Owner","changedAt":"<time>","note":null},{"versionNo":2,"changeKind":"confirm","changedByDisplayName":"Owner","changedAt":"<time>","note":null}],"replaced":[],"replacedBy":[]}';
const SNAPSHOT_SHARED_CONVERSATION = '{"kind":"conversation","expiresAt":"<time>","withheld":0,"source":{"title":"Harbour notes","kind":"paste","mediaType":"text/plain","createdAt":"<time>"},"revision":{"revisionNo":1,"createdAt":"<time>","contentText":"Harbour notes\\n\\nThe invented crane order is signed.\\n\\nThe invented budget stays at 4.5 million.\\n"},"layout":{"kind":"document","format":"plain","blocks":[{"type":"paragraph","start":0,"end":13,"ranges":[[0,13]]},{"type":"paragraph","start":15,"end":50,"ranges":[[15,50]]},{"type":"paragraph","start":52,"end":93,"ranges":[[52,93]]}]},"marks":[{"record":{"kind":"decision","title":"The crane order is signed","reviewState":"confirmed","lifecycleStatus":"unknown","statedRole":"owner","statementMode":"quoted","statedByDisplayName":"Owner","recordedAt":"<time>","effectiveAt":null,"effectiveAtStatus":"unknown","observedAt":null,"observedAtStatus":"not_applicable","body":""},"approval":{"approvedByDisplayName":"Owner","authority":"owner","approvedAt":"<time>","note":null},"spans":[{"startChar":15,"endChar":50,"anchorResult":"exact","role":"primary"}]}]}';
const SNAPSHOT_SHARED_PICTURE = '{"kind":"picture","expiresAt":"<time>","withheld":0,"project":null,"decisions":[{"record":{"kind":"decision","title":"The crane order is signed","reviewState":"confirmed","lifecycleStatus":"unknown","statedRole":"owner","statementMode":"quoted","statedByDisplayName":"Owner","recordedAt":"<time>","effectiveAt":null,"effectiveAtStatus":"unknown","observedAt":null,"observedAtStatus":"not_applicable"},"approval":{"approvedByDisplayName":"Owner","authority":"owner","approvedAt":"<time>","note":null},"replaced":[],"primaryEvidence":{"sourceTitle":"Harbour notes","revisionNo":1,"role":"primary","anchorResult":"exact","available":true,"startLine":3,"endLine":3,"excerpt":"The invented crane order is signed."},"staleness":{"lastObservedAt":null,"label":"unknown"}}],"openQuestions":[]}';
const SNAPSHOT_AGENTS_BODY = 'f18492d1eaab6758a480841724d901776d5f9ef3f7b875fd8dcc9b0f44af381b';
