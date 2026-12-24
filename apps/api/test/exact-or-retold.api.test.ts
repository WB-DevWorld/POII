// Whether a saved chat's words are exact or retold (ADR-0026) goes with every passage quoted from it: on the record, in a
// context pack and in the files for coding agents. A passage of any other source says nothing about it.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { AgentInstructionsResponse, ContextPackResponse, MeResponse, RecordDetail, SourceView } from '@poii/contracts';
import type { PackRecord } from '../src/domain/context-pack.js';
import { captureChat } from '../src/db/schema/index.js';
import { client, createFreshDatabase, skipIntegration, span, startApi, type Client, type TestApi } from './helpers.js';

describe('exact or retold (integration, fresh database)', { skip: skipIntegration }, () => {
  let fresh: Awaited<ReturnType<typeof createFreshDatabase>> | undefined;
  let api: TestApi | undefined;
  let c: Client;
  let me: MeResponse;

  before(async () => {
    fresh = await createFreshDatabase();
    api = await startApi(fresh.url);
    c = client(api.base);
    me = MeResponse.parse((await c.get('/v1/me')).body);
  });
  after(async () => {
    await api?.close();
    await fresh?.drop();
  });

  /** A confirmed decision quoting a source; `tool` makes that source a saved chat, as the capture service stores one. */
  async function decision(title: string, tool: 'claude_code' | 'claude' | null, aiAllowed = true) {
    const content = `We agreed on this: ${title}.\n`;
    const source = SourceView.parse((await c.post('/v1/sources', { kind: 'paste', title: `Source of ${title}`, content, aiAllowed })).body);
    if (tool) {
      await api!.db.orm.insert(captureChat).values({
        id: randomUUID(), workspaceId: me.workspace.id, connectionId: randomUUID(), tool, fidelity: tool === 'claude_code' ? 'exact' : 'retold',
        toolChatId: randomUUID(), chatKey: 'C-TEST01', sourceId: source.id, assistantActorId: me.actor.id, createdByActorId: me.actor.id,
      });
    }
    const record = RecordDetail.parse((await c.post('/v1/records', {
      kind: 'decision', title, statementMode: 'quoted', statedRole: 'owner', evidence: [{ sourceId: source.id, ...span(content, content.trim()) }],
    })).body);
    assert.ok((await c.post(`/v1/records/${record.id}/confirm`, {})).status < 300);
    return { id: record.id, sourceId: source.id };
  }

  test('the record, the pack and the agent files say it, and a pasted source stays silent', async () => {
    const exact = await decision('Exact chat', 'claude_code');
    const retold = await decision('Retold chat', 'claude');
    const pasted = await decision('Pasted note', null);
    const said = async (id: string) => RecordDetail.parse((await c.get(`/v1/records/${id}`)).body).evidence[0]!.sourceFidelity;
    assert.deepEqual([await said(exact.id), await said(retold.id), await said(pasted.id)], ['exact', 'retold', undefined]);

    const pack = ContextPackResponse.parse((await c.post('/v1/exports/context-pack', {})).body);
    const inPack = new Map((pack.json.records as PackRecord[]).map(r => [r.id, r.evidence[0]!]));
    assert.deepEqual([exact, retold].map(r => inPack.get(r.id)!.sourceFidelity), ['exact', 'retold']);
    assert.equal('sourceFidelity' in inPack.get(pasted.id)!, false);
    assert.equal(pack.markdown.split('words `retold`: retold by the assistant, POII cannot check them').length, 2);
    assert.equal(pack.markdown.split('words `exact`: saved word for word').length, 2);

    const files = AgentInstructionsResponse.parse((await c.post('/v1/exports/agent-instructions', {})).body);
    const text = await (await fetch(`${api!.base}/v1/exports/${files.exportRunId}/files/AGENTS.md`)).text();
    assert.equal(text.split('words `retold`').length, 2);
  });

  test('a never-send chat says nothing about itself in a pack for an AI, and a deleted one nothing anywhere', async () => {
    const secret = await decision('Private chat', 'claude', false);
    const forAi = await c.post('/v1/exports/context-pack', { destination: 'ai', recordIds: [secret.id] });
    assert.ok(!JSON.stringify(forAi.body).includes('retold'));
    assert.ok((await c.del(`/v1/sources/${secret.sourceId}`)).status < 300);
    const evidence = RecordDetail.parse((await c.get(`/v1/records/${secret.id}`)).body).evidence[0]!;
    assert.deepEqual([evidence.available, evidence.sourceFidelity], [false, undefined]);
  });
});
