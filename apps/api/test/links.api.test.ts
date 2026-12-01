// Recognition levels 5 and 7 (ADR-0015 §6) through the real HTTP API on a fresh, migrated database: sources
// identified the same way, "same as" suggested on arrival, typed links made by a person and suggested by a token, a
// rejected suggestion that does not come back, and AI context. Nothing is mocked.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { AI_CONTEXT_HEADER, CreatedTokenResponse, LinkView, RecognitionView, SourceView, WITHHELD_HEADER } from '@poii/contracts';
import { DAY, fromNow, session, startApiWith, type Browserish } from './auth-helpers.js';
import { createFreshDatabase, nonce, skipIntegration, type TestApi } from './helpers.js';

describe('recognition levels 5 and 7 (integration, fresh database)', { skip: skipIntegration }, () => {
  let db: { url: string; drop: () => Promise<void> } | undefined;
  let api: TestApi | undefined;
  let owner: Browserish;
  let agent: Browserish;

  before(async () => {
    db = await createFreshDatabase();
    api = await startApiWith(db.url);
    owner = session(api.base);
    const minted = await owner.post('/v1/tokens', { name: 'linker', scopes: ['propose'], expiresAt: fromNow(DAY) });
    agent = session(api.base, { bearer: CreatedTokenResponse.parse(minted.body).secret });
  });

  after(async () => {
    await api?.close();
    await db?.drop();
  });

  async function newSource(body: Record<string, unknown>) {
    const r = await owner.post('/v1/sources', { kind: 'paste', ...body });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return SourceView.parse(r.body);
  }
  const links = async (id: string, as = owner, headers?: Record<string, string>) => {
    const r = await as.get(`/v1/sources/${id}/links`, headers);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return { items: (r.body as unknown[]).map(l => LinkView.parse(l)), headers: r.headers };
  };

  test('the same source by link, DOI or ISBN is recognised (level 5) and suggested as "same as" on arrival', async () => {
    const tag = nonce();
    const article = await newSource({
      title: `Harbour article ${tag}`, content: `Harbour article ${tag}\nThe harbour opens in spring.\n`,
      origin: { url: `https://www.example.org/harbour-${tag}/?utm_source=mail` },
    });
    const paper = await newSource({ title: `Paper ${tag}`, content: `Paper ${tag}\nDOI: 10.1000/harbour.${tag}\n\nWe measured the tides.\n` });

    // The same article saved again from another link form, and the paper's notes naming its DOI near the top.
    const again = await newSource({
      title: `Harbour article, saved again ${tag}`, content: `Saved copy ${tag}\nThe harbour opens in spring, says the article.\n`,
      origin: { url: `http://example.org/harbour-${tag}#top` },
    });
    const notes = await newSource({ title: `Notes on the paper ${tag}`, content: `Notes ${tag}\ndoi 10.1000/HARBOUR.${tag}.\n\nTides matter.\n` });

    const rec = RecognitionView.parse((await owner.get(`/v1/sources/${again.id}/recognition`)).body);
    assert.deepEqual(rec.identifiers, [{ kind: 'url', value: `example.org/harbour-${tag}` }]);
    assert.deepEqual(rec.sameSource.map(s => [s.sourceId, s.identifiers.map(i => i.kind)]), [[article.id, ['url']]]);

    const suggested = (await links(again.id)).items;
    assert.deepEqual(suggested.map(l => [l.kind, l.madeBy, l.state, (l.basis as { level?: number }).level]), [['same_as', 'recognition', 'suggested', 5]]);
    assert.deepEqual([suggested[0]!.fromSource.id, suggested[0]!.toSource.id].sort(), [article.id, again.id].sort());
    assert.deepEqual((await links(notes.id)).items.map(l => [l.kind, l.state]), [['same_as', 'suggested']], 'the DOI ignores case');
    assert.equal((await links(paper.id)).items.length, 1);

    // A conversation that mentions the DOI is not the paper.
    const chat = await newSource({
      title: `Chat ${tag}`, content: `### Message 1 · user · person · 2026-11-01T10:00:00Z\n\n> Look at 10.1000/harbour.${tag}\n`,
      origin: { importedFrom: 'chatgpt-export', provider: 'chatgpt' },
    });
    assert.equal((await links(chat.id)).items.length, 0);
  });

  test('the same text after normalisation is suggested as "same as" (level 2)', async () => {
    const tag = nonce();
    const a = await newSource({ title: `Plan ${tag}`, content: `Plan ${tag}\r\nWe keep   one region.\r\n` });
    const b = await newSource({ title: `Plan copy ${tag}`, content: `Plan ${tag}\nWe keep one region.\n\n` });
    const found = (await links(b.id)).items;
    assert.deepEqual(found.map(l => [l.kind, (l.basis as { level?: number }).level]), [['same_as', 2]]);
    assert.deepEqual([found[0]!.fromSource.id, found[0]!.toSource.id].sort(), [a.id, b.id].sort());
  });

  test('a person links, a token suggests, a rejected suggestion does not come back; AI context withholds never-send', async () => {
    const tag = nonce();
    const draft = await newSource({ title: `Draft ${tag}`, content: `Draft ${tag}\nWe use the blue bucket.\n` });
    const final = await newSource({ title: `Final ${tag}`, content: `Final ${tag}\nWe use the green bucket.\n` });
    const secret = await newSource({ title: `Secret ${tag}`, content: `Secret ${tag}\nThe budget is private.\n`, aiAllowed: false });

    const made = await owner.post('/v1/links', { fromSourceId: final.id, toSourceId: draft.id, kind: 'replaces', note: 'The final version' });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.deepEqual([LinkView.parse(made.body).state, LinkView.parse(made.body).madeBy], ['confirmed', 'person']);
    assert.equal((await owner.post('/v1/links', { fromSourceId: final.id, toSourceId: draft.id, kind: 'replaces' })).status, 200, 'linking twice changes nothing');
    assert.equal((await owner.post('/v1/links', { fromSourceId: final.id, toSourceId: final.id, kind: 'supports' })).status, 400);

    const suggestion = await agent.post('/v1/links', { fromSourceId: draft.id, toSourceId: final.id, kind: 'contradicts' });
    assert.equal(suggestion.status, 201, JSON.stringify(suggestion.body));
    const s = LinkView.parse(suggestion.body);
    assert.deepEqual([s.state, s.madeBy], ['suggested', 'agent']);
    assert.equal((await agent.patch(`/v1/links/${s.id}`, { state: 'confirmed' })).status, 403);
    assert.equal(LinkView.parse((await owner.patch(`/v1/links/${s.id}`, { state: 'rejected' })).body).state, 'rejected');
    const again = await agent.post('/v1/links', { fromSourceId: draft.id, toSourceId: final.id, kind: 'contradicts' });
    assert.equal(again.status, 409);
    assert.equal(again.body.error, 'suggestion_rejected');

    // "Same as" has no direction: either order is the same link.
    const same1 = LinkView.parse((await owner.post('/v1/links', { fromSourceId: draft.id, toSourceId: secret.id, kind: 'same_as' })).body);
    const same2 = await owner.post('/v1/links', { fromSourceId: secret.id, toSourceId: draft.id, kind: 'same_as' });
    assert.equal(same2.status, 200);
    assert.equal(LinkView.parse(same2.body).id, same1.id);

    const all = await links(draft.id);
    assert.equal(all.items.length, 3);
    const forAi = await links(draft.id, owner, { [AI_CONTEXT_HEADER]: '1' });
    assert.equal(forAi.items.length, 2);
    assert.equal(forAi.headers.get(WITHHELD_HEADER), '1');
    assert.equal((await owner.get(`/v1/sources/${secret.id}/links`, { [AI_CONTEXT_HEADER]: '1' })).body.error, 'ai_not_allowed');

    assert.equal((await agent.del(`/v1/links/${same1.id}`)).status, 403);
    assert.equal((await owner.del(`/v1/links/${same1.id}`)).status, 204);
    assert.equal((await owner.get(`/v1/sources/${secret.id}`)).status, 200, 'sources stay');
  });
});
