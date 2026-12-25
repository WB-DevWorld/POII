// ADR-0020 Ask POII, build step 6 (proposals), through the real HTTP API on a fresh, migrated database, signed in as the
// owner and as an approver (Better Auth with the test password). Every provider response is MOCKED (hand-written here
// and replayed by a stub fetch injected into the provider clients; no provider is called and no key is real).
// - §11 test 4, "nothing confirms from chat": "Propose as candidate" makes one candidate, stated by the AI actor of the
//   provider and model that answered (ai_extracted), created by the person who pressed, with the cited passage as primary
//   evidence and the answer block as supporting evidence; proposing twice (also at once) never makes two; a person's own
//   proposal goes through POST /v1/records, stated by that person, paraphrased, citing only what the chat opened. No
//   approval exists until a person with authority confirms, elsewhere; tokens propose nothing from a chat.
// - Never-send (§8): a proposal from a withheld answer or a never-send passage is refused and nothing is saved; a
//   candidate made from a chat inherits the chat's flag, both ways.
// - The candidates of finding decisions still take the same path (insertAiCandidate).
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import {
  AcceptInvitationResponse, AiExecuteResponse, AiPreviewResponse, ChatCreatedResponse, ChatProposalSavedResponse, ChatTurnPreviewResponse,
  ChatTurnSentResponse, ChatTurnView, CreatedInvitationResponse, MeResponse, RecordDetail, SourceDetail,
} from '@poii/contracts';
import { and, count, eq, inArray } from 'drizzle-orm';
import { AnthropicAiExecution } from '../src/adapters/anthropic.ai-execution.js';
import { OpenAiAiExecution } from '../src/adapters/openai.ai-execution.js';
import { GatedAiExecution } from '../src/ai/execution.js';
import { buildRegistrations, providerStatuses } from '../src/ai/factory.js';
import { actor, approval, auditEvent, record } from '../src/db/schema/index.js';
import { JobRunner } from '../src/jobs/job-runner.js';
import { FAKE_KEY, startSigninAiApi, stubFetch, type Recorded } from './ai.helpers.js';
import { DAY, fromNow, session, type Browserish } from './auth-helpers.js';
import { createFreshDatabase, nonce, skipIntegration, span, type TestApi } from './helpers.js';

/** Letters only, so that the words a chat searches for stay whole words. */
const letters = (tag: string) => tag.toLowerCase().replace(/[^a-z0-9]/g, '').replace(/[0-9]/g, d => 'ghijklmnop'[Number(d)]!);

function anthropicText(text: string): Recorded {
  return {
    _mocked: 'MOCKED: hand-written Anthropic Messages response for test/chats-proposals.api.test.ts',
    status: 200,
    body: {
      id: 'msg_mocked', type: 'message', role: 'assistant', model: 'mocked', content: [{ type: 'text', text }],
      stop_reason: 'end_turn', usage: { input_tokens: 40, output_tokens: 120, cache_creation_input_tokens: 1800, cache_read_input_tokens: 0 },
    },
  };
}
const anthropicAnswer = (answer: unknown) => anthropicText(JSON.stringify(answer));
/** The last occurrence: a chat's header holds its title, the first 80 characters of the first message. */
const lastSpan = (text: string, needle: string) => {
  const at = text.lastIndexOf(needle);
  assert.ok(at >= 0, needle);
  return { startChar: at, endChar: at + needle.length };
};

describe('Ask POII, proposals (integration, MOCKED provider responses)', { skip: skipIntegration }, () => {
  let database: { url: string; drop: () => Promise<void> };
  let api: TestApi;
  let owner: Browserish;
  let ownerId: string;
  let approver: { browser: Browserish; id: string };
  let viewer: { browser: Browserish; id: string };
  let token: Browserish;
  let logins = 0;
  const stub = stubFetch();
  const t = letters(nonce());

  async function join(role: 'approver' | 'viewer') {
    const created = CreatedInvitationResponse.parse((await owner.post('/v1/people/invitations', { role })).body);
    const browser = session(api.base);
    const login = `proposals${role}${++logins}_${Date.now() % 100000}`;
    const reply = await browser.post(`/v1/invitations/${created.path.slice('/invitations/'.length)}/accept`, {
      login, password: 'a long member password', displayName: `${role} ${logins}`,
    });
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    AcceptInvitationResponse.parse(reply.body);
    return { browser, id: MeResponse.parse((await browser.get('/v1/me')).body).actor.id };
  }
  async function paste(title: string, content: string): Promise<SourceDetail> {
    const reply = await owner.post('/v1/sources', { title, kind: 'paste', content, aiAllowed: true });
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    const detail = await owner.get(`/v1/sources/${reply.body.id}`);
    assert.equal(detail.status, 200, JSON.stringify(detail.body));
    return SourceDetail.parse(detail.body);
  }
  async function turnOf(chatId: string, turnNo = 1): Promise<ChatTurnView> {
    const reply = await owner.get(`/v1/chats/${chatId}/turns/${turnNo}`);
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    return ChatTurnView.parse(reply.body);
  }
  /** The key of the passage (of `s`) whose text holds `needle`. */
  const passageKey = (p: ChatTurnPreviewResponse, s: SourceDetail, needle: string) => p.items.find(i => i.kind === 'passage' && i.sourceId === s.id
    && s.currentRevision.contentText.slice(i.startChar!, i.endChar!).includes(needle))?.key;
  /**
   * A chat started by the owner and answered by the MOCKED provider: `answer` is given the preview's items and returns
   * the answer the provider sends back.
   */
  async function answeredChat(message: string, answer: (p: ChatTurnPreviewResponse) => unknown) {
    const started = await owner.post('/v1/chats', { message, scope: { kind: 'workspace' } });
    assert.equal(started.status, 201, JSON.stringify(started.body));
    const chatId = ChatCreatedResponse.parse(started.body).chatId;
    const previewed = await owner.post(`/v1/chats/${chatId}/turns/1/preview`, {});
    assert.equal(previewed.status, 201, JSON.stringify(previewed.body));
    const p = ChatTurnPreviewResponse.parse(previewed.body);
    stub.enqueue(anthropicAnswer(answer(p)));
    const sent = await owner.post(`/v1/chats/${chatId}/turns/1/send`, { previewId: p.previewId });
    assert.equal(sent.status, 202, JSON.stringify(sent.body));
    assert.equal(ChatTurnSentResponse.parse(sent.body).state, 'waiting');
    await api.app.get(JobRunner).drain();
    const turn = await turnOf(chatId);
    assert.equal(turn.state, 'answered', JSON.stringify(turn));
    return { chatId, p, turn };
  }
  const propose = (who: Browserish, chatId: string, proposalNo: number, turnNo = 1) => who.post(`/v1/chats/${chatId}/turns/${turnNo}/proposals/${proposalNo}`, {});
  async function recordOf(id: string, who: Browserish = owner): Promise<RecordDetail> {
    const reply = await who.get(`/v1/records/${id}`);
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    return RecordDetail.parse(reply.body);
  }
  const records = async () => Number((await api.db.orm.select({ n: count() }).from(record))[0]!.n);
  const approvals = async () => Number((await api.db.orm.select({ n: count() }).from(approval))[0]!.n);
  const auditsOf = (action: string, targetId: string) => api.db.orm.select().from(auditEvent)
    .where(and(eq(auditEvent.action, action), eq(auditEvent.targetId, targetId)));
  const refused = (reply: { status: number; body: any }, status: number, error: string) => {
    assert.equal(reply.status, status, JSON.stringify(reply.body));
    assert.equal(reply.body.error, error, JSON.stringify(reply.body));
  };

  before(async () => {
    database = await createFreshDatabase();
    api = await startSigninAiApi(database.url, (settings, db) => {
      const statuses = providerStatuses(settings);
      const registrations = buildRegistrations(settings, statuses, (provider, model) => (provider === 'anthropic'
        ? new AnthropicAiExecution({ apiKey: FAKE_KEY, model, fetch: stub.fetch })
        : new OpenAiAiExecution({ apiKey: FAKE_KEY, model, fetch: stub.fetch })));
      return new GatedAiExecution(db, settings, registrations, statuses);
    }, { POII_AI_PROVIDER_DEFAULT: 'anthropic' });
    owner = session(api.base);
    assert.equal((await owner.signIn()).status, 200);
    ownerId = MeResponse.parse((await owner.get('/v1/me')).body).actor.id;
    approver = await join('approver');
    viewer = await join('viewer');
    const minted = await owner.post('/v1/tokens', { name: `proposals ${t}`, scopes: ['read', 'propose'], expiresAt: fromNow(DAY) });
    assert.equal(minted.status, 201, JSON.stringify(minted.body));
    token = session(api.base, { bearer: minted.body.secret });
  });

  after(async () => {
    await api?.close();
    await database?.drop();
  });

  test('"Propose as candidate": one candidate stated by the AI actor and created by the person who pressed; never two, never confirmed', async () => {
    const word = `Brackenford${t}`;
    const opens = `The ${word} bridge opens at 06:40 on weekdays.`;
    const repairs = `The ${word} bridge closes for repairs in March.`;
    const s1 = await paste(`Bridge notes ${t}`, `Bridge notes ${t}\n\n${opens}\n\n${repairs}\n`);
    const quoted = await owner.post('/v1/records', {
      kind: 'decision', title: `${word} bridge opens at 06:40`, statementMode: 'quoted', statedRole: 'owner',
      evidence: [{ sourceId: s1.id, ...span(s1.currentRevision.contentText, opens), role: 'primary' }],
    });
    assert.equal(quoted.status, 201, JSON.stringify(quoted.body));
    assert.equal((await owner.post(`/v1/records/${quoted.body.id}/confirm`, {})).status, 200);
    const approvalsBefore = await approvals();

    const { chatId, turn } = await answeredChat(`When does the ${word} bridge open?`, p => {
      const opensKey = passageKey(p, s1, '06:40');
      const repairsKey = passageKey(p, s1, 'repairs');
      const recordKey = p.items.find(i => i.kind === 'record' && i.recordId === quoted.body.id)?.key;
      assert.ok(opensKey && repairsKey && recordKey, JSON.stringify(p.items));
      return {
        coverage: 'answered',
        statements: [
          { text: opens, citations: [{ item: opensKey, quote: opens }] },
          { text: repairs, citations: [{ item: repairsKey, quote: repairs }] },
        ],
        proposals: [
          { kind: 'decision', title: `${word} bridge opens at 06:40`, body: 'Weekdays only.', item: opensKey, quote: opens },
          { kind: 'fact', title: `${word} bridge repairs in March`, body: '', item: repairsKey, quote: repairs },
          { kind: 'fact', title: 'A record is not a passage', body: '', item: recordKey, quote: '06:40' },
          { kind: 'fact', title: 'A quote that is not there', body: '', item: opensKey, quote: 'opens at midnight' },
        ],
      };
    });
    // A proposal citing a record, or whose quote fails, was dropped when the answer was saved: two drafts, no record yet.
    assert.deepEqual(turn.proposals.map(pr => [pr.proposalNo, pr.sourceId, pr.recordId]), [[1, s1.id, null], [2, s1.id, null]]);
    const assistantId = turn.answer!.answeredByActorId;
    const assistant = (await api.db.orm.select().from(actor).where(eq(actor.id, assistantId)))[0]!;
    assert.equal(assistant.kind, 'ai_assistant');
    const recordsBefore = await records();

    // Who may press: a person with `propose`. Not a viewer, not a token or the connector.
    refused(await propose(viewer.browser, chatId, 1), 403, 'role_not_allowed');
    refused(await propose(token, chatId, 1), 403, 'forbidden');
    refused(await propose(owner, chatId, 3), 404, 'not_found');
    assert.equal((await propose(owner, chatId, 6)).status, 400);
    assert.equal(await records(), recordsBefore, 'nothing was saved by a refusal');

    // The approver presses (not the person who started the chat): one candidate.
    const first = await propose(approver.browser, chatId, 1);
    assert.equal(first.status, 201, JSON.stringify(first.body));
    const saved = ChatProposalSavedResponse.parse(first.body);
    assert.deepEqual([saved.chatId, saved.turnNo, saved.proposalNo], [chatId, 1, 1]);
    const rec = await recordOf(saved.recordId);
    assert.deepEqual([rec.reviewState, rec.statementMode, rec.statedRole, rec.statedByActorId, rec.statedByDisplayName],
      ['candidate', 'ai_extracted', 'assistant', assistantId, assistant.displayName], 'stated by the AI actor of the provider and model that answered');
    assert.ok(rec.statedByDisplayName!.startsWith('Anthropic '));
    assert.deepEqual([rec.kind, rec.title, rec.body, rec.aiAllowed], ['decision', `${word} bridge opens at 06:40`, 'Weekdays only.', true]);
    assert.deepEqual(rec.approvals, [], 'nothing is confirmed from a chat');
    const row = (await api.db.orm.select().from(record).where(eq(record.id, saved.recordId)))[0]!;
    assert.equal(row.createdByActorId, approver.id, 'created by the person who pressed');
    assert.equal(rec.versions[0]!.changedByActorId, approver.id);
    // Primary: the cited passage at the revision used. Supporting: the answer block, in the chat at the answer's revision.
    assert.equal(rec.evidence.length, 2);
    const [primary, supporting] = [rec.evidence.find(e => e.role === 'primary')!, rec.evidence.find(e => e.role === 'supporting')!];
    assert.deepEqual([primary.sourceId, primary.revisionId, primary.locator.excerpt], [s1.id, s1.currentRevision.id, opens]);
    assert.deepEqual([supporting.sourceId, supporting.revisionId], [chatId, turn.answer!.revisionId]);
    assert.ok(supporting.locator.excerpt.includes(opens) && supporting.locator.excerpt.includes(repairs), 'the answer block it was drafted with');

    // Proposing again, by anyone: the same candidate. At once, by two people: still one.
    const again = await propose(owner, chatId, 1);
    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.equal(ChatProposalSavedResponse.parse(again.body).recordId, saved.recordId);
    const both = await Promise.all([propose(owner, chatId, 2), propose(approver.browser, chatId, 2)]);
    assert.deepEqual(both.map(b => b.status).sort(), [200, 201], JSON.stringify(both.map(b => b.body)));
    assert.equal(both[0]!.body.recordId, both[1]!.body.recordId);
    assert.equal(await records(), recordsBefore + 2, 'two proposals, two candidates');

    const shown = await turnOf(chatId);
    assert.deepEqual(shown.proposals.map(pr => [pr.recordId !== null, pr.proposedAt !== null]), [[true, true], [true, true]]);
    assert.deepEqual([shown.proposals[0]!.recordId, shown.proposals[0]!.proposedByActorId], [saved.recordId, approver.id]);
    const notes = await auditsOf('chat.proposal_saved', chatId);
    assert.equal(notes.length, 2);
    assert.ok(notes.every(n => (n.details as { by: string }).by === 'ai_draft'));
    assert.ok(!JSON.stringify(notes.map(n => n.details)).includes(word), 'ids and keys only, never the text');
    assert.equal(await approvals(), approvalsBefore, 'no approval from anything in the chat');

    // Attribution stays apart from approval: the owner confirms elsewhere, and who stated and who created stay as they were.
    assert.equal((await owner.post(`/v1/records/${saved.recordId}/confirm`, {})).status, 200);
    const confirmed = await recordOf(saved.recordId);
    assert.deepEqual([confirmed.reviewState, confirmed.statedByActorId, confirmed.statedRole, confirmed.approvals.map(a => a.approvedByActorId)],
      ['confirmed', assistantId, 'assistant', [ownerId]]);
    assert.equal((await api.db.orm.select().from(record).where(eq(record.id, saved.recordId)))[0]!.createdByActorId, approver.id);
    assert.equal(await approvals(), approvalsBefore + 1);
  });

  test('never send to AI: a proposal from a withheld answer or a never-send passage is refused; a candidate inherits the chat\'s flag', async () => {
    const word = `Saltmarrow${t}`;
    const pier = `The ${word} pier is painted blue every autumn.`;
    const crane = `The ${word} crane lifts at most twelve tonnes.`;
    const s3 = await paste(`Pier notes ${t}`, `Pier notes ${t}\n\n${pier}\n`);
    const s4 = await paste(`Crane notes ${t}`, `Crane notes ${t}\n\n${crane}\n`);
    const { chatId, turn } = await answeredChat(`What about the ${word} pier and crane?`, p => {
      const pierKey = passageKey(p, s3, 'blue');
      const craneKey = passageKey(p, s4, 'tonnes');
      assert.ok(pierKey && craneKey, JSON.stringify(p.items));
      return {
        coverage: 'answered',
        statements: [{ text: `${pier} ${crane}`, citations: [{ item: pierKey, quote: pier }, { item: craneKey, quote: crane }] }],
        proposals: [
          { kind: 'fact', title: `${word} pier is blue`, body: '', item: pierKey, quote: pier },
          { kind: 'fact', title: `${word} crane lifts twelve tonnes`, body: '', item: craneKey, quote: crane },
        ],
      };
    });
    assert.equal(turn.proposals.length, 2);
    const recordsBefore = await records();
    const own = (sourceId: string, text: string, needle: string) => owner.post('/v1/records', {
      fromChatId: chatId, kind: 'fact', title: 'In my words', statementMode: 'paraphrased', evidence: [{ sourceId, ...lastSpan(text, needle) }],
    });
    const chatText = (await owner.get(`/v1/sources/${chatId}`)).body.currentRevision.contentText as string;

    // The crane's source becomes never send to AI: the answer, whose request held it, is withheld with its proposals.
    assert.equal((await owner.patch(`/v1/sources/${s4.id}`, { aiAllowed: false })).status, 200);
    assert.equal((await turnOf(chatId)).answerAiAllowed, false);
    for (const n of [1, 2]) {
      const reply = await propose(owner, chatId, n);
      refused(reply, 409, 'ai_not_allowed');
      assert.equal(reply.body.details.check, 'answer');
    }
    // A person's own proposal: a passage of the never-send source, a citation of a withheld answer, the chat holding it.
    const fromCrane = await own(s4.id, s4.currentRevision.contentText, crane);
    refused(fromCrane, 409, 'ai_not_allowed');
    assert.equal(fromCrane.body.details.check, 'passage');
    const fromPier = await own(s3.id, s3.currentRevision.contentText, pier);
    refused(fromPier, 409, 'ai_not_allowed');
    assert.equal(fromPier.body.details.check, 'answer');
    const fromMessage = await own(chatId, chatText, `What about the ${word} pier`);
    refused(fromMessage, 409, 'ai_not_allowed');
    assert.equal(fromMessage.body.details.check, 'chat');
    assert.equal(await records(), recordsBefore, 'nothing was saved');

    // Allowed again: the answer comes back, and so do its proposals.
    assert.equal((await owner.patch(`/v1/sources/${s4.id}`, { aiAllowed: true })).status, 200);
    const pierSaved = await propose(owner, chatId, 1);
    assert.equal(pierSaved.status, 201, JSON.stringify(pierSaved.body));
    assert.equal((await recordOf(pierSaved.body.recordId)).aiAllowed, true);

    // The person marks the chat itself never send to AI: its answers are not withheld, so a proposal is still made, and
    // the candidate, which cites the chat, inherits the chat's flag; allowing the chat again brings it back.
    assert.equal((await owner.patch(`/v1/sources/${chatId}`, { aiAllowed: false })).status, 200);
    assert.equal((await turnOf(chatId)).answerAiAllowed, true);
    const craneSaved = await propose(owner, chatId, 2);
    assert.equal(craneSaved.status, 201, JSON.stringify(craneSaved.body));
    assert.equal((await recordOf(craneSaved.body.recordId)).aiAllowed, false, 'never send to AI, from the chat it cites');
    assert.equal((await recordOf(pierSaved.body.recordId)).aiAllowed, false, 'and the earlier candidate quoting the chat too');
    assert.equal((await owner.patch(`/v1/sources/${chatId}`, { aiAllowed: true })).status, 200);
    assert.deepEqual([(await recordOf(craneSaved.body.recordId)).aiAllowed, (await recordOf(pierSaved.body.recordId)).aiAllowed], [true, true]);
    const made = await api.db.orm.select({ n: count() }).from(approval).where(inArray(approval.recordId, [pierSaved.body.recordId, craneSaved.body.recordId]));
    assert.equal(Number(made[0]!.n), 0, 'no approval');
  });

  test('a person\'s own proposal goes through POST /v1/records: stated by the person, paraphrased, citing only what the chat opened', async () => {
    const word = `Wrenholm${t}`;
    const ferry = `The ${word} ferry takes forty cars and two coaches.`;
    const other = `The ${word} harbour office closes at noon on Saturdays.`;
    const s5 = await paste(`Ferry capacity ${t}`, `Ferry capacity ${t}\n\n${ferry}\n\n${other}\n`);
    const message = `How many cars does the ${word} ferry take?`;
    const { chatId, turn } = await answeredChat(message, p => {
      const ferryKey = passageKey(p, s5, 'forty cars');
      assert.ok(ferryKey, JSON.stringify(p.items));
      return { coverage: 'answered', statements: [{ text: ferry, citations: [{ item: ferryKey, quote: ferry }] }], proposals: [] };
    });
    const citation = turn.answer!.statements[0]!.citations[0]!;
    assert.deepEqual([citation.sourceId, citation.revisionId, citation.quote], [s5.id, s5.currentRevision.id, ferry]);
    const s5Text = s5.currentRevision.contentText;
    const chatText = (await owner.get(`/v1/sources/${chatId}`)).body.currentRevision.contentText as string;
    const approvalsBefore = await approvals();
    const body = (evidence: unknown[], extra: Record<string, unknown> = {}) => ({
      fromChatId: chatId, kind: 'requirement', title: `${word} ferry capacity`, body: 'Forty cars.', statementMode: 'paraphrased', evidence, ...extra,
    });
    const inCitation = { sourceId: s5.id, revisionId: s5.currentRevision.id, ...span(s5Text, 'forty cars') };
    const ownMessage = { sourceId: chatId, ...lastSpan(chatText, message) };

    // The owner: stated by the owner, in role owner, paraphrased; a part of a passage a checked citation opened.
    const mine = await owner.post('/v1/records', body([inCitation]));
    assert.equal(mine.status, 201, JSON.stringify(mine.body));
    const r1 = RecordDetail.parse(mine.body);
    assert.deepEqual([r1.reviewState, r1.statedByActorId, r1.statedRole, r1.statementMode, r1.approvals], ['candidate', ownerId, 'owner', 'paraphrased', []]);
    assert.deepEqual([r1.evidence[0]!.sourceId, r1.evidence[0]!.revisionId, r1.evidence[0]!.locator.excerpt], [s5.id, s5.currentRevision.id, 'forty cars']);
    // Their own message in the chat: at the newest revision, and at the revision that added it.
    const fromMessage = await owner.post('/v1/records', body([ownMessage], { statedRole: 'owner', statedByActorId: ownerId }));
    assert.equal(fromMessage.status, 201, JSON.stringify(fromMessage.body));
    assert.deepEqual([fromMessage.body.evidence[0].sourceId, fromMessage.body.statedRole], [chatId, 'owner']);
    const atAdded = await owner.post('/v1/records', body([{ ...ownMessage, revisionId: turn.message.revisionId }]));
    assert.equal(atAdded.status, 201, JSON.stringify(atAdded.body));

    // The approver: stated by the approver, in role third_party; never from someone else's message.
    const theirs = await approver.browser.post('/v1/records', body([inCitation]));
    assert.equal(theirs.status, 201, JSON.stringify(theirs.body));
    assert.deepEqual([theirs.body.statedByActorId, theirs.body.statedRole, theirs.body.statementMode], [approver.id, 'third_party', 'paraphrased']);
    refused(await approver.browser.post('/v1/records', body([ownMessage])), 400, 'chat_proposal_evidence');
    refused(await approver.browser.post('/v1/records', body([inCitation], { statedRole: 'owner' })), 400, 'attribution_mismatch');

    // Anything else is refused: a passage no checked citation opened, the answer block, another revision, a mix.
    const recordsBefore = await records();
    const answerBlock = { sourceId: chatId, ...span(chatText, `${ferry} [`) };
    for (const evidence of [
      [{ sourceId: s5.id, ...span(s5Text, other) }],
      [{ sourceId: s5.id, ...span(s5Text, `${ferry}\n\n${other}`) }],
      [answerBlock],
      [inCitation, answerBlock],
    ]) {
      refused(await owner.post('/v1/records', body(evidence)), 400, 'chat_proposal_evidence');
    }
    for (const extra of [
      { statementMode: 'quoted' }, { statementMode: 'ai_extracted' }, { statedRole: 'third_party' }, { statedByActorId: approver.id },
      { statedName: 'Mira' },
    ]) {
      refused(await owner.post('/v1/records', body([inCitation], extra)), 400, 'attribution_mismatch');
    }
    // The cited characters at a newer revision of the source: no checked citation opened that revision.
    const s5New = `${s5Text}
A later note.
`;
    assert.equal((await owner.post(`/v1/sources/${s5.id}/revisions`, { content: s5New })).status, 201);
    refused(await owner.post('/v1/records', body([{ sourceId: s5.id, ...span(s5New, 'forty cars') }])), 400, 'chat_proposal_evidence');
    assert.equal((await owner.post('/v1/records', body([inCitation]))).status, 201, 'the revision the citation used still opens it');
    refused(await token.post('/v1/records', body([inCitation])), 403, 'forbidden');
    refused(await owner.post('/v1/records', { ...body([inCitation]), fromChatId: s5.id }), 404, 'not_found');
    assert.equal(await records(), recordsBefore + 1, 'nothing was saved by a refusal');

    // Marking the chat in the reading view stays as it was: without fromChatId nothing of this applies.
    const marked = await owner.post('/v1/records', {
      kind: 'fact', title: 'Marked in the reading view', statementMode: 'quoted', statedRole: 'unknown', evidence: [answerBlock],
    });
    assert.equal(marked.status, 201, JSON.stringify(marked.body));

    const notes = await auditsOf('chat.proposal_saved', chatId);
    assert.equal(notes.length, 5);
    assert.ok(notes.every(n => (n.details as { by: string }).by === 'person'));
    assert.deepEqual((notes.find(n => (n.details as { recordId: string }).recordId === r1.id)!.details as { places: unknown }).places,
      [{ kind: 'citation', turnNo: 1, itemKey: citation.itemKey }]);
    assert.ok(!JSON.stringify(notes.map(n => n.details)).includes(word), 'ids and keys only, never the text');
    assert.equal(await approvals(), approvalsBefore, 'nothing is confirmed from a chat');
  });

  test('the candidates of finding decisions take the same path: stated by the AI actor, ai_extracted, one evidence span', async () => {
    const decision = `Decision: the ${t} depot opens on Mondays.`;
    const src = await paste(`Depot notes ${t}`, `Depot notes ${t}\n${decision}\n`);
    const previewed = await owner.post('/v1/ai/preview', { sourceId: src.id, tier: 'mid' });
    assert.equal(previewed.status, 201, JSON.stringify(previewed.body));
    const p = AiPreviewResponse.parse(previewed.body);
    stub.enqueue(anthropicText(JSON.stringify({
      candidates: [{ kind: 'decision', title: `The ${t} depot opens on Mondays`, body: '', quote: decision, startChar: 0, endChar: decision.length }],
    })));
    const executed = await owner.post('/v1/ai/execute', { previewId: p.previewId });
    assert.equal(executed.status, 200, JSON.stringify(executed.body));
    const reply = AiExecuteResponse.parse(executed.body);
    assert.equal(reply.records.length, 1, JSON.stringify(reply));
    const rec = await recordOf(reply.records[0]!.id);
    assert.deepEqual([rec.reviewState, rec.statedRole, rec.statementMode, rec.evidence.length, rec.evidence[0]!.locator.excerpt, rec.approvals],
      ['candidate', 'assistant', 'ai_extracted', 1, decision, []]);
    assert.equal(rec.versions[0]!.note, `AI extraction, preview ${p.previewId} (anthropic ${reply.model})`);
    const created = (await auditsOf('record.created', rec.id))[0]!.details as Record<string, unknown>;
    assert.deepEqual([created.evidenceCount, created.statementMode, created.previewId, created.provider], [1, 'ai_extracted', p.previewId, 'anthropic']);
  });
});
