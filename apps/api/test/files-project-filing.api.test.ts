// A file added from a project's page is filed in that project once the job has brought it in (`projectId` on
// `POST /v1/sources/files`), as a source of text added there is filed by `POST /v1/filing`: the same path, the same
// check of the project, and the same never-send rule. Through the real HTTP API on a fresh, migrated database, with
// real jobs and the real reading child. Every PDF is made by test/file-reading/pdf-fixtures.ts from invented words.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { BRING_IN_FILE_JOB, CreateProjectRequest, ProjectView, SourceDetail, SourceFiling } from '@poii/contracts';
import { and, count, eq } from 'drizzle-orm';
import type { RequestContext } from '../src/common/request-context.js';
import { newId } from '../src/common/util.js';
import { actor, auditEvent, job, workspace } from '../src/db/schema/index.js';
import { JobRunner } from '../src/jobs/job-runner.js';
import { OrganiseService } from '../src/modules/organise/organise.service.js';
import { makePdf } from './file-reading/pdf-fixtures.js';
import { bringIn, BringInResult, uploadFile, type Install } from './files-helpers.js';
import { client, createFreshDatabase, nonce, skipIntegration, startApi, type Client } from './helpers.js';

const run = nonce();

describe('a file added from a project is filed there once brought in (integration, fresh database)', { skip: skipIntegration }, () => {
  let one: Install;
  let drop: () => Promise<void> = async () => undefined;
  before(async () => {
    const fresh = await createFreshDatabase();
    drop = fresh.drop;
    const api = await startApi(fresh.url, { POII_UPLOAD_CHUNK_BYTES: String(64 * 1024) });
    one = { api, c: client(api.base) };
  });
  after(async () => {
    await one?.api.close();
    await drop();
  });

  const pdf = (words: string) => makePdf({ pages: [{ lines: [`${words} (${run}).`, 'An invented page for filing.'] }] });

  async function project(name: string, neverSendDefault = false): Promise<ProjectView> {
    const r = await one.c.post('/v1/projects', { name: `${name} ${run}`, neverSendDefault });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return ProjectView.parse(r.body);
  }
  async function filingOf(c: Client, sourceId: string): Promise<SourceFiling> {
    const r = await c.get(`/v1/sources/${sourceId}/filing`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return SourceFiling.parse(r.body);
  }
  const bringInJobs = async () =>
    Number((await one.api.db.orm.select({ n: count() }).from(job).where(eq(job.kind, BRING_IN_FILE_JOB)))[0]!.n);

  test('a PDF brought in with a project is filed there as its home; the same bytes from another project are filed there too, not as home', async () => {
    const quay = await project('Quay');
    const bytes = pdf('The quay opens at six');
    const { result } = await bringIn(one, 'quay.pdf', bytes, { projectId: quay.id });
    assert.ok(result, 'the job succeeded');
    assert.deepEqual([result.outcome, result.deduplicated, result.reading?.state], ['created', false, 'read']);
    assert.deepEqual(result.filing, { projectId: quay.id, filed: true, neverSendTightened: false });
    assert.deepEqual((await filingOf(one.c, result.sourceId)).projects.map(p => [p.id, p.isHome, p.filedByRule]), [[quay.id, true, false]]);
    // Filed by the one path for filing, audited as a person's filing is.
    const audited = await one.api.db.orm.select({ details: auditEvent.details }).from(auditEvent)
      .where(and(eq(auditEvent.action, 'source.filed'), eq(auditEvent.targetId, quay.id)));
    assert.equal(audited.length, 1);
    assert.deepEqual((audited[0]!.details as { sourceIds: string[] }).sourceIds, [result.sourceId]);

    // The same bytes again, from another project: the same source, filed there as well; its home stays the first.
    const slip = await project('Slipway');
    const again = await bringIn(one, 'quay-again.pdf', bytes, { projectId: slip.id });
    assert.ok(again.result);
    assert.deepEqual([again.result.sourceId, again.result.deduplicated], [result.sourceId, true]);
    assert.deepEqual(again.result.filing, { projectId: slip.id, filed: true, neverSendTightened: false });
    const both = await filingOf(one.c, result.sourceId);
    assert.deepEqual(both.projects.map(p => [p.id, p.isHome]).sort(), [[quay.id, true], [slip.id, false]].sort());

    // Without a project nothing is filed, and the result names no filing.
    const loose = await bringIn(one, 'loose.pdf', pdf('Nothing is filed'));
    assert.ok(loose.result);
    assert.equal(loose.result.filing, undefined);
    assert.deepEqual((await filingOf(one.c, loose.result.sourceId)).projects, []);
  });

  test('a never-send project makes the file never-send when the job files it, as filing does', async () => {
    const vault = await project('Vault', true);
    const { result } = await bringIn(one, 'vault.pdf', pdf('The vault plan stays private'), { projectId: vault.id });
    assert.ok(result);
    assert.deepEqual(result.filing, { projectId: vault.id, filed: true, neverSendTightened: true });
    const d = await one.c.get(`/v1/sources/${result.sourceId}`);
    assert.equal(SourceDetail.parse(d.body).aiAllowed, false);
  });

  test('a project the person cannot file in is refused before anything is read: another workspace, an archived project, a read-only token', async () => {
    const before = await bringInJobs();

    // A project of another workspace is not there for this person.
    const other = (await one.api.db.orm.insert(workspace).values({ id: newId(), name: `Other workspace ${run}` }).returning())[0]!;
    const person = (await one.api.db.orm.insert(actor).values({
      id: newId(), workspaceId: other.id, kind: 'person', displayName: 'Other owner', authority: 'owner', details: {},
    }).returning())[0]!;
    const theirs: RequestContext = { actor: { ...person, role: 'owner' }, workspace: { id: other.id, name: other.name }, requestId: `other-${run}` };
    const theirProject = await one.api.app.get(OrganiseService).createProject(theirs, CreateProjectRequest.parse({ name: `Their project ${run}` }));
    const up = await uploadFile(one, 'theirs.pdf', pdf('Not for their project'));
    const foreign = await one.c.post('/v1/sources/files', { uploadId: up.id, projectId: theirProject.id });
    assert.deepEqual([foreign.status, foreign.body.error], [404, 'not_found'], JSON.stringify(foreign.body));

    // An archived project takes nothing new, as filing says.
    const shut = await project('Shut');
    assert.equal((await one.c.patch(`/v1/projects/${shut.id}`, { archived: true })).status, 200);
    const archived = await one.c.post('/v1/sources/files', { uploadId: up.id, projectId: shut.id });
    assert.deepEqual([archived.status, archived.body.error], [409, 'project_archived'], JSON.stringify(archived.body));

    // A token that may only read files nothing and brings nothing in.
    const open = await project('Open');
    const token = await one.c.post('/v1/tokens', { name: `reader ${run}`, scopes: ['read'], expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
    assert.equal(token.status, 201, JSON.stringify(token.body));
    const byToken = await fetch(`${one.api.base}/v1/sources/files`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token.body.secret}` },
      body: JSON.stringify({ uploadId: up.id, projectId: open.id }),
    });
    assert.equal(byToken.status, 403);

    assert.equal(await bringInJobs(), before, 'no job was queued for any of them');
    const projects = ProjectView.array().parse((await one.c.get('/v1/projects')).body);
    assert.equal(projects.find(p => p.id === open.id)?.sourceCount, 0);
  });

  test('a project archived while the file is read leaves the source kept and unfiled, and says so', async () => {
    const late = await project('Late');
    const up = await uploadFile(one, 'late.pdf', pdf('Filed too late'));
    const started = await one.c.post('/v1/sources/files', { uploadId: up.id, projectId: late.id });
    assert.equal(started.status, 202, JSON.stringify(started.body));
    // The job has not run yet (tests drain the queue by hand): the project is archived first.
    assert.equal((await one.c.patch(`/v1/projects/${late.id}`, { archived: true })).status, 200);
    await one.api.app.get(JobRunner).drain();
    const done = await one.c.get(`/v1/jobs/${started.body.jobId}`);
    assert.equal(done.body.status, 'succeeded', JSON.stringify(done.body));
    const result = BringInResult.parse(done.body.result);
    assert.deepEqual(result.filing, { projectId: late.id, filed: false, neverSendTightened: false });
    assert.deepEqual((await filingOf(one.c, result.sourceId)).projects, []);
    assert.equal((await one.c.get(`/v1/sources/${result.sourceId}`)).status, 200, 'the source is kept');
  });
});
