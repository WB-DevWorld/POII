// Tests for ci-passed.mjs and its use in publish.yml. GitHub is MOCKED by a local HTTP server; nothing talks to
// GitHub. Run: node --test infra/scripts/ci-passed.test.mjs
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CI_WORKFLOW_PATH, ciPassed, passedCiRun, waitForCiPass } from './ci-passed.mjs';
import { createApi } from './promotion-class.mjs';

const SCRIPT = fileURLToPath(new URL('./ci-passed.mjs', import.meta.url));
const PUBLISH = fileURLToPath(new URL('../../.github/workflows/publish.yml', import.meta.url));
const REPO = 'Example-Org/POII';
const TOKEN = 'test-token';
// The commit of the 2026-12-02 incident and its CI run, as GitHub answered them.
const SHA = 'fce95ddc5df2f4847a2487be064b89b58beacb4b';
const OTHER = 'a'.repeat(40);

function ciRun(id, overrides = {}) {
  return {
    id, path: CI_WORKFLOW_PATH, event: 'workflow_dispatch', status: 'completed', conclusion: 'success', head_branch: 'main', head_sha: SHA,
    display_title: 'TITLE-MUST-NOT-BE-PRINTED', head_repository: { full_name: REPO }, repository: { full_name: REPO }, ...overrides,
  };
}
const codeqlRun = id => ciRun(id, { path: '.github/workflows/codeql.yml', event: 'push' });

/**
 * A mock GitHub. `runs` are the workflow runs; each has `jobs` (names, default one job) that show as check runs
 * of type github-actions on the run's commit. `extraChecks` are further check runs (other apps). `hideFor`
 * answers the commit's check runs as empty for the first n looks (a run that has only just finished).
 */
async function startGitHub({ runs = [], extraChecks = [], hideFor = 0, fail } = {}) {
  const state = { calls: [], looks: 0 };
  const jobs = [];
  for (const run of runs) for (const [k, name] of (run.jobs ?? [run.path === CI_WORKFLOW_PATH ? 'verify' : 'analyze']).entries()) {
    jobs.push({ id: run.id * 100 + k, name, run });
  }
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://mock');
    const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.method !== 'GET') return send(405, { message: 'the script must only read' });
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { message: 'Bad credentials' });
    const prefix = `/repos/${REPO}`;
    if (!url.pathname.startsWith(prefix)) return send(404, { message: 'Not Found' });
    const path = url.pathname.slice(prefix.length);
    state.calls.push(path + url.search);
    const forced = fail?.(path);
    if (forced) return send(forced, { message: 'SERVER-MESSAGE-MUST-NOT-BE-PRINTED' });
    let match;
    if ((match = /^\/commits\/([0-9a-f]{40})\/check-runs$/.exec(path))) {
      state.looks += 1;
      if (state.looks <= hideFor) return send(200, { total_count: 0, check_runs: [] });
      const list = [
        ...jobs.filter(j => j.run.head_sha === match[1]).map(j => ({
          id: j.id, name: j.name, head_sha: j.run.head_sha, status: 'completed', conclusion: j.run.conclusion,
          app: { slug: 'github-actions' }, check_suite: { id: j.run.id * 3 }, output: { title: 'OUTPUT-MUST-NOT-BE-PRINTED' },
        })),
        ...extraChecks.filter(c => c.head_sha === match[1]),
      ];
      return send(200, { total_count: list.length, check_runs: list });
    }
    if ((match = /^\/actions\/jobs\/(\d+)$/.exec(path))) {
      const job = jobs.find(j => j.id === Number(match[1]));
      return job ? send(200, { id: job.id, run_id: job.run.id, name: job.name }) : send(404, { message: 'Not Found' });
    }
    if ((match = /^\/actions\/runs\/(\d+)$/.exec(path))) {
      const run = runs.find(r => r.id === Number(match[1]));
      if (!run) return send(404, { message: 'Not Found' });
      const { jobs: _jobs, ...body } = run;
      return send(200, body);
    }
    // Deliberately no answer for /actions/workflows/ci.yml/runs: the filtered run list is not to be used.
    return send(404, { message: 'Not Found' });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  return { state, url, api: createApi({ baseUrl: url, token: TOKEN, repo: REPO, retryDelayMs: 1 }), close: () => new Promise(resolve => server.close(resolve)) };
}

async function withGitHub(world, body) {
  const gh = await startGitHub(world);
  try { return await body(gh); } finally { await gh.close(); }
}

describe('ciPassed (GitHub MOCKED)', () => {
  test('finds the passed CI run of the commit through its check runs, reading the job and the run by id', async () => {
    await withGitHub({ runs: [codeqlRun(46920280115), ciRun(46920280116)] }, async gh => {
      assert.equal(await ciPassed(gh.api, SHA), 46920280116);
      assert.ok(gh.state.calls.some(call => call.startsWith(`/commits/${SHA}/check-runs?`) && call.includes('filter=latest')));
      assert.ok(gh.state.calls.includes('/actions/jobs/4692028011600'));
      assert.ok(gh.state.calls.includes('/actions/runs/46920280116'));
      assert.ok(!gh.state.calls.some(call => call.startsWith('/actions/workflows/')), 'never the filtered run list');
      // CI's `verify` job is looked at first, so CodeQL's run is not read at all.
      assert.ok(!gh.state.calls.includes('/actions/runs/46920280115'));
    });
  });

  test('a push run and a dispatch run both count; one run with several jobs is read once', async () => {
    await withGitHub({ runs: [ciRun(7, { event: 'push', jobs: ['dependency-review', 'verify'] })] }, async gh => {
      assert.equal(await ciPassed(gh.api, SHA), 7);
      assert.equal(gh.state.calls.filter(call => call === '/actions/runs/7').length, 1);
    });
  });

  test('only a passed ci.yml run on main for exactly that commit, from a push or a dispatch in this repository, counts', async () => {
    const cases = {
      'no run at all': [],
      'CI failed': [ciRun(7, { conclusion: 'failure' })],
      'CI still running': [ciRun(7, { status: 'in_progress', conclusion: null })],
      'a pull request run': [ciRun(7, { event: 'pull_request' })],
      'a run from a fork': [ciRun(7, { head_repository: { full_name: 'Someone/POII' } })],
      'another branch': [ciRun(7, { head_branch: 'feature' })],
      'another workflow file': [codeqlRun(7)],
      'a run of another commit': [ciRun(7, { head_sha: OTHER })],
    };
    for (const [label, runs] of Object.entries(cases)) {
      await withGitHub({ runs }, async gh => {
        assert.equal(await ciPassed(gh.api, SHA), null, label);
      });
    }
  });

  test('check runs of other apps and check runs that name another commit are not followed', async () => {
    const extraChecks = [
      { id: 900, name: 'verify', head_sha: SHA, status: 'completed', conclusion: 'success', app: { slug: 'some-other-app' }, check_suite: { id: 1 } },
      { id: 901, name: 'verify', head_sha: OTHER, status: 'completed', conclusion: 'success', app: { slug: 'github-actions' }, check_suite: { id: 2 } },
    ];
    await withGitHub({ extraChecks }, async gh => {
      assert.equal(await ciPassed(gh.api, SHA), null);
      assert.ok(!gh.state.calls.some(call => call.startsWith('/actions/jobs/')));
    });
  });

  test('an error or an odd answer is never read as "no run": it throws', async () => {
    await withGitHub({ runs: [ciRun(7)], fail: path => (path.endsWith('/check-runs') ? 500 : 0) }, async gh => {
      await assert.rejects(ciPassed(gh.api, SHA), /GitHub API/);
    });
    await withGitHub({ runs: [ciRun(7)], fail: path => (path.startsWith('/actions/jobs/') ? 404 : 0) }, async gh => {
      await assert.rejects(ciPassed(gh.api, SHA), /GitHub API/);
    });
    await assert.rejects(ciPassed({ get: async () => ({ total_count: 1 }), repo: REPO }, SHA), /unexpected shape/);
    await assert.rejects(ciPassed({ get: async () => ({ check_runs: [{ id: 5, head_sha: SHA, app: { slug: 'github-actions' } }] }), repo: REPO }, SHA), /unexpected shape/);
    await assert.rejects(ciPassed({ get: async () => ({}), repo: REPO }, 'fce95dd'), /40-character/);
  });

  test('passedCiRun accepts an answer without `repository` (older shape) but never another repository', () => {
    const { repository: _r, ...withoutRepository } = ciRun(7);
    assert.equal(passedCiRun(withoutRepository, SHA, REPO), true);
    assert.equal(passedCiRun(ciRun(7, { repository: { full_name: 'Someone/POII' } }), SHA, REPO), false);
    assert.equal(passedCiRun(ciRun(7), SHA, REPO.toLowerCase()), true);
  });

  test('waitForCiPass looks again while the run does not show yet, and gives up after the last look', async () => {
    const waits = [];
    const wait = async ms => { waits.push(ms); };
    await withGitHub({ runs: [ciRun(7)], hideFor: 2 }, async gh => {
      assert.equal(await waitForCiPass(gh.api, SHA, { looks: 6, delayMs: 10_000, wait }), 7);
      assert.deepEqual(waits, [10_000, 10_000]);
    });
    waits.length = 0;
    await withGitHub({ runs: [], hideFor: 0 }, async gh => {
      assert.equal(await waitForCiPass(gh.api, SHA, { looks: 3, delayMs: 5, wait }), null);
      assert.deepEqual(waits, [5, 5]);
      assert.equal(gh.state.looks, 3);
    });
  });
});

describe('ci-passed.mjs on the command line', () => {
  let workDir;
  let counter = 0;
  before(() => { workDir = mkdtempSync(join(tmpdir(), 'poii-ci-passed-test-')); });
  after(() => rmSync(workDir, { recursive: true, force: true }));

  function cli(env) {
    const summaryFile = join(workDir, `summary-${counter++}.md`);
    writeFileSync(summaryFile, '');
    const fullEnv = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot ?? '', GITHUB_TOKEN: TOKEN, GITHUB_REPOSITORY: REPO, GITHUB_STEP_SUMMARY: summaryFile, CI_LOOK_DELAY_MS: '0', ...env };
    return new Promise(resolve => {
      execFile(process.execPath, [SCRIPT], { env: fullEnv, timeout: 30_000 }, (error, stdout, stderr) => {
        resolve({ code: error ? error.code ?? 1 : 0, stdout, stderr, summary: readFileSync(summaryFile, 'utf8') });
      });
    });
  }

  test('exits 0 and names the run when CI passed, even when the run shows only on a later look', async () => {
    await withGitHub({ runs: [ciRun(46920280116)], hideFor: 2 }, async gh => {
      const result = await cli({ GITHUB_API_URL: gh.url, SOURCE_SHA: SHA });
      assert.equal(result.code, 0, result.stdout + result.stderr);
      assert.match(result.summary, /CI passed on main for `fce95dd\S+`: run \[46920280116\]/);
      assert.equal(gh.state.looks, 3);
    });
  });

  test('exits 1 when no passed run shows after every look, and prints nothing private', async () => {
    await withGitHub({ runs: [ciRun(7, { conclusion: 'failure' })] }, async gh => {
      const result = await cli({ GITHUB_API_URL: gh.url, SOURCE_SHA: SHA, CI_LOOKS: '3' });
      assert.equal(result.code, 1);
      assert.match(result.stderr, /::error::No successful CI run on main for `fce95dd\S+` \(looked 3 times/);
      assert.equal(gh.state.looks, 3);
      for (const text of [result.stdout, result.stderr, result.summary]) {
        assert.doesNotMatch(text, /MUST-NOT-BE-PRINTED|test-token/);
      }
    });
  });

  test('a GitHub error stops it as "could not be asked", without the server message or the token', async () => {
    await withGitHub({ runs: [ciRun(7)], fail: () => 502 }, async gh => {
      const result = await cli({ GITHUB_API_URL: gh.url, SOURCE_SHA: SHA });
      assert.equal(result.code, 1);
      assert.match(result.stderr, /GitHub could not be asked \(.*502.*\)\. Nothing is published/);
      assert.doesNotMatch(result.stderr + result.stdout + result.summary, /MUST-NOT-BE-PRINTED|test-token/);
    });
  });

  test('refuses a short or missing SHA, odd counts, and a plain-http GitHub that is not loopback', async () => {
    for (const env of [{ SOURCE_SHA: 'fce95dd' }, {}, { SOURCE_SHA: SHA, CI_LOOKS: 'six' }, { SOURCE_SHA: SHA, GITHUB_API_URL: 'http://api.example.com' }]) {
      const result = await cli(env);
      assert.equal(result.code, 1, JSON.stringify(env));
      assert.match(result.stderr, /::error::/);
    }
  });
});

describe('publish.yml uses it', () => {
  const yml = readFileSync(PUBLISH, 'utf8');
  const steps = yml.slice(yml.indexOf('    steps:'));

  test('a manual start checks CI with ci-passed.mjs before anything is built, not with the filtered run list', () => {
    assert.match(steps, /- name: A manual start publishes only a main commit that passed CI\n\s+if: github\.event_name == 'workflow_dispatch'/);
    assert.match(steps, /run: node infra\/scripts\/ci-passed\.mjs/);
    assert.match(steps, /SOURCE_SHA: \$\{\{ github\.sha \}\}/);
    assert.doesNotMatch(yml, /actions\/workflows\/ci\.yml\/runs/);
    const check = steps.indexOf('node infra/scripts/ci-passed.mjs');
    for (const later of ['docker/setup-buildx-action', 'docker/login-action', 'docker/build-push-action']) {
      assert.ok(steps.indexOf(later) > check, `${later} comes after the CI check`);
    }
  });

  test('the check runs on the pinned Node of ADR-0002, from the checkout of the commit being published', () => {
    const checkout = steps.indexOf('uses: actions/checkout@');
    const node = steps.indexOf('uses: actions/setup-node@');
    const check = steps.indexOf('node infra/scripts/ci-passed.mjs');
    assert.ok(checkout >= 0 && checkout < node && node < check);
    assert.match(steps.slice(checkout, node), /ref: \$\{\{ github\.event\.workflow_run\.head_sha \|\| github\.sha \}\}/);
    assert.match(steps.slice(node, check), /node-version: 24\.19\.0/);
    // The manual start only reads: the check runs and the run. No write permission is added for it.
    assert.match(yml, /permissions:\n\s+contents: read\n\s+packages: write\n(?:\s+#.*\n)*\s+actions: read\n\s+checks: read\njobs:/);
  });
});
