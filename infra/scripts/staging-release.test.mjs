// Tests for staging-release.mjs against an in-process mock of the GitHub REST endpoints it reads and of
// the staging /health/live endpoint. The mock imitates response shapes read from GitHub's API on
// 2026-12-01 (runs 46542050050 and 46542834459, the artifact of publish run 46542424226, the CI runs of
// `00dc782`, compare `00dc782...main`); it is not GitHub. No network beyond 127.0.0.1.
// Run: node --test "infra/scripts/*.test.mjs"
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createApi } from './promotion-class.mjs';
import {
  CI_WORKFLOW_PATH, MAX_NEWER_COMMITS, PUBLISH_WORKFLOW_PATH, StagingError,
  ciPassed, findPublished, readServedVersion, recheckRelease, relate, resolveRelease,
} from './staging-release.mjs';

const SCRIPT = fileURLToPath(new URL('./staging-release.mjs', import.meta.url));
const WORKFLOW = fileURLToPath(new URL('../../.github/workflows/deploy-staging.yml', import.meta.url));
const REPO = 'Example-Org/POII';
const TOKEN = 'test-token';

/** Commit n of the mock history: a deterministic 40-hex SHA. */
const sha = n => n.toString(16).padStart(8, '0').padEnd(40, 'd');
const sha12 = n => sha(n).slice(0, 12);
/** A commit that is not on main's line (a side branch). */
const SIDE = 'e'.repeat(40);

function publishRun(id, headN, overrides = {}) {
  return {
    id, path: PUBLISH_WORKFLOW_PATH, event: 'workflow_run', status: 'completed', conclusion: 'success', head_branch: 'main',
    head_sha: sha(headN), run_attempt: 1, display_title: 'TITLE-MUST-NOT-BE-PRINTED', head_repository: { full_name: REPO }, repository: { full_name: REPO }, ...overrides,
  };
}
function ciRun(id, n, overrides = {}) {
  return {
    id, path: CI_WORKFLOW_PATH, event: 'push', status: 'completed', conclusion: 'success', head_branch: 'main', head_sha: sha(n),
    display_title: 'TITLE-MUST-NOT-BE-PRINTED', head_repository: { full_name: REPO }, repository: { full_name: REPO }, ...overrides,
  };
}
/** The release artifact a publish run uploads; workflow_run.head_sha is the run's label, as GitHub lists it. */
function release(runId, builtN, labelN = builtN, overrides = {}) {
  return {
    id: runId * 10, name: `poii-release-${sha(builtN)}`, expired: false, created_at: `2026-12-01T00:${String(runId % 60).padStart(2, '0')}:00Z`,
    workflow_run: { id: runId, head_branch: 'main', head_sha: sha(labelN) }, ...overrides,
  };
}

/**
 * A mock GitHub. World:
 *   count       commits 0..count-1 exist, oldest first, one line
 *   main        index of the head of main (default count-1); later commits exist but are not on main yet
 *   runs        runs answered by GET /actions/runs/{id}; each shows one check run on its commit (Checks API)
 *   artifacts   every artifact
 *   fail(path, hit)  returns an HTTP status to answer instead
 */
async function startGitHub(world = {}) {
  const count = world.count ?? 6;
  const mainIndex = world.main ?? count - 1;
  const index = ref => (ref === 'main' ? mainIndex : ref === SIDE ? 'side' : Array.from({ length: count }, (_, n) => sha(n)).indexOf(ref));
  const hits = new Map();
  const state = { calls: [] };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://mock');
    const send = (code, body) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.method !== 'GET') return send(405, { message: 'the script must only read' });
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { message: 'Bad credentials' });
    const prefix = `/repos/${REPO}`;
    if (!url.pathname.startsWith(prefix)) return send(404, { message: 'Not Found' });
    const path = url.pathname.slice(prefix.length);
    state.calls.push(path + url.search);
    hits.set(path, (hits.get(path) ?? 0) + 1);
    const forced = world.fail?.(path, hits.get(path));
    if (forced) return send(forced, { message: 'SERVER-MESSAGE-MUST-NOT-BE-PRINTED' });
    const perPage = Number(url.searchParams.get('per_page') ?? 30);
    const page = Number(url.searchParams.get('page') ?? 1);
    const slice = list => list.slice((page - 1) * perPage, page * perPage);
    let match;
    if ((match = /^\/actions\/runs\/(\d+)$/.exec(path))) {
      const found = (world.runs ?? []).find(r => String(r.id) === match[1]);
      return found ? send(200, found) : send(404, { message: 'Not Found' });
    }
    if ((match = /^\/actions\/runs\/(\d+)\/artifacts$/.exec(path))) {
      const list = (world.artifacts ?? []).filter(a => String(a.workflow_run.id) === match[1]);
      return send(200, { total_count: list.length, artifacts: slice(list) });
    }
    if (path === '/actions/artifacts') {
      const list = (world.artifacts ?? []).filter(a => a.name === url.searchParams.get('name'));
      return send(200, { total_count: list.length, artifacts: slice(list) });
    }
    // The Checks API, as ci-passed.mjs reads it: every run of `runs` shows one job (check run) on its commit.
    // There is deliberately no answer for the filtered run list /actions/workflows/ci.yml/runs.
    if ((match = /^\/commits\/([0-9a-f]{40})\/check-runs$/.exec(path))) {
      const list = (world.runs ?? []).filter(r => r.head_sha === match[1]).map(r => ({
        id: r.id * 1000 + 1, name: r.path === CI_WORKFLOW_PATH ? 'verify' : 'images', head_sha: r.head_sha, status: r.status, conclusion: r.conclusion,
        app: { slug: 'github-actions' }, check_suite: { id: r.id * 7 },
      }));
      return send(200, { total_count: list.length, check_runs: slice(list) });
    }
    if ((match = /^\/actions\/jobs\/(\d+)$/.exec(path))) {
      const found = (world.runs ?? []).find(r => r.id * 1000 + 1 === Number(match[1]));
      return found ? send(200, { id: Number(match[1]), run_id: found.id }) : send(404, { message: 'Not Found' });
    }
    if ((match = /^\/compare\/([0-9a-f]{40}|main)\.\.\.([0-9a-f]{40}|main)$/.exec(path))) {
      const base = index(match[1]);
      const head = index(match[2]);
      if (base === -1 || head === -1) return send(404, { message: 'Not Found' });
      if (base === 'side' || head === 'side') {
        return base === head
          ? send(200, { status: 'identical', ahead_by: 0, behind_by: 0, total_commits: 0, merge_base_commit: { sha: SIDE }, commits: [] })
          : send(200, { status: 'diverged', ahead_by: 1, behind_by: 2, total_commits: 1, merge_base_commit: { sha: sha(0) }, commits: [{ sha: SIDE }] });
      }
      if (base === head) return send(200, { status: 'identical', ahead_by: 0, behind_by: 0, total_commits: 0, merge_base_commit: { sha: sha(base) }, commits: [] });
      if (base > head) return send(200, { status: 'behind', ahead_by: 0, behind_by: base - head, total_commits: 0, merge_base_commit: { sha: sha(head) }, commits: [] });
      const range = Array.from({ length: head - base }, (_, k) => ({ sha: sha(base + 1 + k), commit: { message: 'MESSAGE-MUST-NOT-BE-PRINTED' } }));
      return send(200, { status: 'ahead', ahead_by: range.length, behind_by: 0, total_commits: range.length, merge_base_commit: { sha: sha(base) }, commits: slice(range) });
    }
    return send(404, { message: 'Not Found' });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  return { state, url, api: createApi({ baseUrl: url, token: TOKEN, repo: REPO, retryDelayMs: 1 }), close: () => new Promise(resolve => server.close(resolve)) };
}

/** A mock staging host answering GET /health/live. `answer` is [status, body] or a function of the request. */
async function startStaging(answer) {
  const server = http.createServer((req, res) => {
    const [code, body] = typeof answer === 'function' ? answer(req) : answer;
    res.writeHead(code, { 'content-type': 'application/json' });
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(resolve => server.close(resolve)) };
}
const live = n => [200, { status: 'ok', version: sha(n), detail: 'BODY-MUST-NOT-BE-PRINTED' }];

async function withGitHub(world, fn) {
  const gh = await startGitHub(world);
  try {
    return await fn(gh);
  } finally {
    await gh.close();
  }
}

/**
 * The incident of 2026-12-01, generalised. Main is commits 0..5. Commit 4 was merged while commit 3 was
 * still in CI, so the publish run that built 3 (run 30) is labelled 4. Commit 4 passed CI too, but its own
 * publish run has not finished yet. Every commit passed CI on a push.
 */
function overlapWorld(extra = {}) {
  return {
    count: 6,
    runs: [publishRun(30, 4), ...Array.from({ length: 6 }, (_, n) => ciRun(100 + n, n)), ...(extra.runs ?? [])],
    artifacts: [release(30, 3, 4), ...(extra.artifacts ?? [])],
    ...extra.world,
  };
}

describe('resolveRelease: which commit a deploy follows', () => {
  test('overlapping merges: the commit that was built and passed CI is deployed, whatever the run is labelled', async () => {
    await withGitHub(overlapWorld({ world: { main: 4 } }), async gh => {
      const result = await resolveRelease(gh.api, { publishRunId: 30 });
      assert.equal(result.deploy, true);
      assert.equal(result.sha, sha(3));
      assert.equal(result.runId, '30');
      assert.match(result.notes.join('\n'), new RegExp(`labelled \`${sha12(4)}\`.*built \`${sha12(3)}\`, 1 commit earlier`));
    });
  });

  test('a publish run labelled with the commit it built has nothing to explain', async () => {
    await withGitHub({ count: 6, runs: [publishRun(31, 5), ciRun(105, 5)], artifacts: [release(31, 5)] }, async gh => {
      const result = await resolveRelease(gh.api, { publishRunId: 31 });
      assert.deepEqual([result.deploy, result.sha, result.notes], [true, sha(5), []]);
    });
  });

  test('a publish run without a release artifact deploys nothing and is not a failure', async () => {
    await withGitHub({ count: 6, runs: [publishRun(32, 5)] }, async gh => {
      const result = await resolveRelease(gh.api, { publishRunId: 32 });
      assert.equal(result.deploy, false);
      assert.match(result.notes[0], /produced no release artifact/);
    });
  });

  test('stops when the publish run is not a successful main run of publish.yml in this repository', async () => {
    const cases = {
      failed: { conclusion: 'failure' },
      'other workflow': { path: '.github/workflows/ci.yml' },
      'other branch': { head_branch: 'feature' },
      'a fork': { head_repository: { full_name: 'Someone/POII' } },
      'still running': { status: 'in_progress', conclusion: null },
    };
    for (const [label, overrides] of Object.entries(cases)) {
      await withGitHub(overlapWorld({ world: { main: 4, runs: [publishRun(30, 4, overrides), ciRun(103, 3)] } }), async gh => {
        await assert.rejects(resolveRelease(gh.api, { publishRunId: 30 }), StagingError, label);
      });
    }
  });

  test('stops on more than one release artifact in one publish run', async () => {
    await withGitHub(overlapWorld({ artifacts: [release(30, 2, 4)] }), async gh => {
      await assert.rejects(resolveRelease(gh.api, { publishRunId: 30 }), /2 release artifacts/);
    });
  });

  test('stops unless a successful CI run on main exists for exactly that commit, from a push or a dispatch here', async () => {
    const cases = {
      'no CI run': [],
      'a pull request run': [ciRun(103, 3, { event: 'pull_request' })],
      'a fork': [ciRun(103, 3, { head_repository: { full_name: 'Someone/POII' } })],
      'another workflow file': [ciRun(103, 3, { path: '.github/workflows/codeql.yml' })],
    };
    for (const [label, ci] of Object.entries(cases)) {
      await withGitHub({ count: 6, main: 4, runs: [publishRun(30, 4), ...ci], artifacts: [release(30, 3, 4)] }, async gh => {
        await assert.rejects(resolveRelease(gh.api, { publishRunId: 30 }), /No successful CI run on main exists/, label);
      });
    }
    await withGitHub({ count: 6, main: 4, runs: [publishRun(30, 4), ciRun(103, 3, { event: 'workflow_dispatch' })], artifacts: [release(30, 3, 4)] }, async gh => {
      assert.equal((await resolveRelease(gh.api, { publishRunId: 30 })).deploy, true, 'a CI run started by main-ci-catchup counts');
    });
  });

  test('never deploys a commit that is not on main', async () => {
    // Commit 5 exists and passed CI on a run that claims main, but main is at 4.
    await withGitHub({ count: 6, main: 4, runs: [publishRun(33, 5), ciRun(105, 5)], artifacts: [release(33, 5)] }, async gh => {
      await assert.rejects(resolveRelease(gh.api, { publishRunId: 33 }), /is not on main \(GitHub compares it to main as behind\)/);
    });
    await withGitHub({ count: 6, runs: [publishRun(34, 5), { ...ciRun(199, 0), head_sha: SIDE }], artifacts: [{ ...release(34, 0), name: `poii-release-${SIDE}` }] }, async gh => {
      await assert.rejects(resolveRelease(gh.api, { publishRunId: 34 }), /is not on main \(GitHub compares it to main as diverged\)/);
    });
  });

  test('stops when the publish run ran for a commit that does not contain the one it claims to have built', async () => {
    await withGitHub({ count: 6, runs: [publishRun(35, 2), ciRun(103, 3)], artifacts: [release(35, 3, 2)] }, async gh => {
      await assert.rejects(resolveRelease(gh.api, { publishRunId: 35 }), new RegExp(`ran for \`${sha(2)}\`, which does not contain \`${sha(3)}\``));
    });
  });

  test('never backwards: a later main commit with published images replaces this one (skip after a publish run, refused by hand, noted in a dry run)', async () => {
    // Commit 4's own publish run (40) finished first; run 30's release for 3 arrives late.
    const world = overlapWorld({ runs: [publishRun(40, 5)], artifacts: [release(40, 4, 5)] });
    await withGitHub(world, async gh => {
      const chained = await resolveRelease(gh.api, { publishRunId: 30 });
      assert.equal(chained.deploy, false);
      assert.match(chained.notes.join('\n'), new RegExp(`Skipped: the later main commit \`${sha(4)}\` already has published images \\(publish run 40\\)`));
      await assert.rejects(resolveRelease(gh.api, { sourceSha: sha(3) }), /Refused: the later main commit .* rollback runbook/);
      const dry = await resolveRelease(gh.api, { sourceSha: sha(3), dryRun: true });
      assert.equal(dry.deploy, true);
      assert.match(dry.notes.join('\n'), /Dry run: a real run would deploy nothing here/);
    });
  });

  test('a later release only counts when a successful main publish run in this repository made it', async () => {
    const forged = [
      [publishRun(41, 5, { head_repository: { full_name: 'Someone/POII' } }), release(41, 5)],
      [publishRun(42, 5, { conclusion: 'failure' }), release(42, 5)],
      [publishRun(43, 5), release(43, 5, 5, { expired: true })],
      [publishRun(44, 5), release(44, 5, 5, { workflow_run: { id: 44, head_branch: 'feature', head_sha: sha(5) } })],
    ];
    for (const [run, artifact] of forged) {
      await withGitHub(overlapWorld({ runs: [run], artifacts: [artifact] }), async gh => {
        assert.equal((await resolveRelease(gh.api, { publishRunId: 30 })).deploy, true, `run ${run.id}`);
      });
    }
  });

  test(`a commit that main has moved more than ${MAX_NEWER_COMMITS} commits past is not deployed automatically`, async () => {
    const count = MAX_NEWER_COMMITS + 5;
    await withGitHub({ count, runs: [publishRun(50, count - 1), ciRun(103, 3)], artifacts: [release(50, 3, count - 1)] }, async gh => {
      const result = await resolveRelease(gh.api, { publishRunId: 50 });
      assert.equal(result.deploy, false);
      assert.match(result.notes.join('\n'), new RegExp(`main is ${count - 4} commits past`));
      assert.ok(!gh.state.calls.some(call => call.startsWith('/actions/artifacts?')), 'no later commit is looked up one by one');
    });
  });

  test('manual dispatch: finds the release even when its publish run is labelled with a later commit', async () => {
    await withGitHub(overlapWorld({ world: { main: 4 } }), async gh => {
      const result = await resolveRelease(gh.api, { sourceSha: sha(3) });
      assert.deepEqual([result.deploy, result.sha, result.runId], [true, sha(3), '30']);
    });
  });

  test('manual dispatch: takes the newest accepted run, skips expired and foreign ones, and stops when none is left', async () => {
    const world = {
      count: 6,
      runs: [publishRun(60, 5), publishRun(61, 5), publishRun(62, 5, { head_repository: { full_name: 'Someone/POII' } }), ciRun(105, 5)],
      artifacts: [release(60, 5), release(61, 5, 5, { expired: true }), release(62, 5)],
    };
    await withGitHub(world, async gh => {
      assert.equal((await resolveRelease(gh.api, { sourceSha: sha(5) })).runId, '60');
      await assert.rejects(resolveRelease(gh.api, { sourceSha: sha(1) }), /No unexpired artifact poii-release-/);
      await assert.rejects(resolveRelease(gh.api, { sourceSha: 'abc' }), /SOURCE_SHA must be/);
    });
  });
});

describe('readServedVersion: what staging serves', () => {
  test('reads the version from /health/live, on the API base when one is given', async () => {
    const seen = [];
    const staging = await startStaging(req => { seen.push(req.url); return live(4); });
    try {
      assert.deepEqual(await readServedVersion({ webBase: 'https://unused.example', apiBase: `${staging.url}/` }), { version: sha(4) });
      assert.deepEqual(await readServedVersion({ webBase: staging.url }), { version: sha(4) });
      assert.deepEqual(seen, ['/health/live', '/health/live']);
    } finally {
      await staging.close();
    }
  });

  test('anything but 200 with a full SHA is "unknown", with the reason and nothing of the body', async () => {
    const answers = [[503, { status: 'down' }], [200, 'not json'], [200, { status: 'ok', version: 'dev' }], [302, {}]];
    for (const answer of answers) {
      const staging = await startStaging(answer);
      try {
        const result = await readServedVersion({ webBase: staging.url });
        assert.equal(result.version, null);
        assert.ok(result.why.length > 0);
        assert.doesNotMatch(result.why, /down|dev|not json/);
      } finally {
        await staging.close();
      }
    }
    const unreachable = await readServedVersion({ webBase: 'http://127.0.0.1:9', timeoutMs: 2000 });
    assert.equal(unreachable.version, null);
  });

  test('refuses plain http except on loopback, and a missing URL', async () => {
    await assert.rejects(readServedVersion({ webBase: 'http://staging.example.org' }), /must use https/);
    await assert.rejects(readServedVersion({ webBase: '' }), /not a valid URL/);
  });
});

describe('recheckRelease: inside the concurrency group, before Dokploy', () => {
  const world = overlapWorld();
  test('staging serves an earlier commit: deploy', async () => {
    await withGitHub(world, async gh => {
      const result = await recheckRelease(gh.api, { sha: sha(3), manual: false, served: { version: sha(1) } });
      assert.equal(result.proceed, true);
      assert.match(result.notes.join('\n'), new RegExp(`Staging serves \`${sha12(1)}\`, an earlier commit`));
    });
  });

  test('staging already serves this commit: deploy again (a re-run after a failure)', async () => {
    await withGitHub(world, async gh => {
      const result = await recheckRelease(gh.api, { sha: sha(3), manual: false, served: { version: sha(3) } });
      assert.equal(result.proceed, true);
      assert.match(result.notes[0], /already serves .* deployed again/);
    });
  });

  test('staging already serves a later commit: skip after a publish run, refused by hand, noted in a dry run', async () => {
    await withGitHub(world, async gh => {
      const chained = await recheckRelease(gh.api, { sha: sha(3), manual: false, served: { version: sha(5) } });
      assert.equal(chained.proceed, false);
      assert.match(chained.notes.join('\n'), new RegExp(`Skipped: staging already serves \`${sha(5)}\`, a later commit`));
      await assert.rejects(recheckRelease(gh.api, { sha: sha(3), manual: true, served: { version: sha(5) } }), /Refused: staging already serves/);
      assert.equal((await recheckRelease(gh.api, { sha: sha(3), manual: true, dryRun: true, served: { version: sha(5) } })).proceed, true);
    });
  });

  test('a later commit was published while this run waited for the group: skip', async () => {
    await withGitHub(overlapWorld({ runs: [publishRun(40, 5)], artifacts: [release(40, 4, 5)] }), async gh => {
      const result = await recheckRelease(gh.api, { sha: sha(3), manual: false, served: { version: sha(1) } });
      assert.equal(result.proceed, false);
      assert.match(result.notes.join('\n'), /Skipped: the later main commit/);
    });
  });

  test('staging cannot be read: the published releases decide alone', async () => {
    await withGitHub(world, async gh => {
      const result = await recheckRelease(gh.api, { sha: sha(3), manual: false, served: { version: null, why: 'HTTP 503' } });
      assert.equal(result.proceed, true);
      assert.match(result.notes[0], /could not be read \(HTTP 503\)/);
    });
  });

  test('staging serves a commit off main\'s line, or one GitHub does not know: refused', async () => {
    await withGitHub(world, async gh => {
      await assert.rejects(recheckRelease(gh.api, { sha: sha(3), manual: false, served: { version: SIDE } }), /neither an earlier nor a later commit/);
      assert.equal((await recheckRelease(gh.api, { sha: sha(3), manual: false, dryRun: true, served: { version: SIDE } })).proceed, true);
      await assert.rejects(recheckRelease(gh.api, { sha: sha(3), manual: false, served: { version: 'f'.repeat(40) } }), /HTTP 404/);
    });
  });

  test('still never deploys a commit that is not on main', async () => {
    await withGitHub({ ...world, main: 2 }, async gh => {
      await assert.rejects(recheckRelease(gh.api, { sha: sha(3), manual: false, served: { version: null, why: 'x' } }), /is not on main/);
    });
  });
});

describe('relate, ciPassed and findPublished against odd answers', () => {
  test('relate rejects counts that do not add up and lists later commits oldest first', async () => {
    await withGitHub({ count: 6 }, async gh => {
      assert.deepEqual(await relate(gh.api, sha(2), 'main'), { status: 'ahead', aheadBy: 3, later: [sha(3), sha(4), sha(5)] });
      assert.deepEqual(await relate(gh.api, sha(5), sha(2)), { status: 'behind', aheadBy: 0, later: [] });
      assert.deepEqual(await relate(gh.api, sha(5), sha(5)), { status: 'identical', aheadBy: 0, later: [] });
    });
    // An answer that claims two later commits but lists one.
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: 'ahead', ahead_by: 2, behind_by: 0, merge_base_commit: { sha: sha(1) }, commits: [{ sha: sha(2) }] }));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const api = createApi({ baseUrl: `http://127.0.0.1:${server.address().port}`, token: TOKEN, repo: REPO, retryDelayMs: 1 });
      await assert.rejects(relate(api, sha(1), 'main'), /listed commits do not add up/);
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  });

  test('ciPassed and findPublished ask GitHub and read only what they need', async () => {
    await withGitHub(overlapWorld(), async gh => {
      assert.equal(await ciPassed(gh.api, sha(3)), 103);
      assert.equal((await findPublished(gh.api, sha(3)))?.id, 30);
      assert.equal(await findPublished(gh.api, sha(4)), null);
      // The commit's check runs, then the job and the run by id: never the filtered run list, which lags.
      assert.ok(gh.state.calls.some(call => call.startsWith(`/commits/${sha(3)}/check-runs?`) && call.includes('filter=latest')));
      assert.ok(gh.state.calls.includes('/actions/jobs/103001'));
      assert.ok(!gh.state.calls.some(call => call.startsWith('/actions/workflows/')));
    });
  });
});

describe('staging-release.mjs on the command line', () => {
  let workDir;
  let counter = 0;
  before(() => { workDir = mkdtempSync(join(tmpdir(), 'poii-staging-release-test-')); });
  after(() => rmSync(workDir, { recursive: true, force: true }));

  function cli(args, gh, extraEnv = {}) {
    const id = counter++;
    const outputFile = join(workDir, `output-${id}.txt`);
    const summaryFile = join(workDir, `summary-${id}.md`);
    const env = {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GITHUB_TOKEN: TOKEN, GITHUB_REPOSITORY: REPO, GITHUB_API_URL: gh?.url ?? 'http://127.0.0.1:9',
      GITHUB_OUTPUT: outputFile, GITHUB_STEP_SUMMARY: summaryFile, STAGING_RETRY_DELAY_MS: '1', ...extraEnv,
    };
    for (const key of Object.keys(env)) if (env[key] === undefined) delete env[key];
    return new Promise(resolve => {
      execFile(process.execPath, [SCRIPT, ...args], { env }, (error, stdout, stderr) => {
        const read = file => { try { return readFileSync(file, 'utf8'); } catch { return ''; } };
        const outputs = Object.fromEntries(read(outputFile).split('\n').filter(Boolean).map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
        resolve({ code: error ? error.code : 0, stdout, stderr, outputs, summary: read(summaryFile) });
      });
    });
  }
  const everything = result => `${result.stdout}${result.stderr}${result.summary}${JSON.stringify(result.outputs)}`;

  test('resolve after a publish run: outputs for the deploy job, and nothing private printed', async () => {
    await withGitHub(overlapWorld({ world: { main: 4 } }), async gh => {
      const result = await cli(['resolve'], gh, { EVENT_NAME: 'workflow_run', PUBLISH_RUN_ID: '30', DRY_RUN: 'false' });
      assert.equal(result.code, 0, result.stderr);
      assert.deepEqual(result.outputs, { enabled: 'true', source_sha: sha(3), publish_run_id: '30' });
      assert.match(result.summary, /labelled `[0-9a-f]{12}`, the head of main when it started/);
      assert.match(result.summary, new RegExp(`Source \`${sha(3)}\` from publish run \\[30\\]`));
      assert.doesNotMatch(everything(result), /MUST-NOT-BE-PRINTED/);
      assert.ok(!everything(result).includes(TOKEN));
    });
  });

  test('resolve: a skip is a success with enabled=false; a refusal and a GitHub failure exit 1 without outputs', async () => {
    const world = overlapWorld({ runs: [publishRun(40, 5)], artifacts: [release(40, 4, 5)] });
    await withGitHub(world, async gh => {
      const skip = await cli(['resolve'], gh, { EVENT_NAME: 'workflow_run', PUBLISH_RUN_ID: '30' });
      assert.deepEqual([skip.code, skip.outputs], [0, { enabled: 'false' }]);
      assert.match(skip.summary, /Skipped: the later main commit/);
      const refused = await cli(['resolve'], gh, { EVENT_NAME: 'workflow_dispatch', SOURCE_SHA: sha(3) });
      assert.deepEqual([refused.code, refused.outputs], [1, {}]);
      assert.match(refused.stderr, /::error::Refused/);
      const dry = await cli(['resolve'], gh, { EVENT_NAME: 'workflow_dispatch', SOURCE_SHA: sha(3), DRY_RUN: 'true' });
      assert.equal(dry.outputs.enabled, 'true');
    });
    await withGitHub({ ...world, fail: path => (path.startsWith('/compare/') ? 500 : undefined) }, async gh => {
      const result = await cli(['resolve'], gh, { EVENT_NAME: 'workflow_run', PUBLISH_RUN_ID: '30' });
      assert.deepEqual([result.code, result.outputs], [1, {}]);
      assert.match(result.stderr, /GitHub could not be asked .*HTTP 500.*Nothing was deployed/);
      assert.doesNotMatch(everything(result), /MUST-NOT-BE-PRINTED/);
    });
  });

  test('resolve: needs the event, exactly the input that belongs to it, and a token; dry runs only by hand', async () => {
    await withGitHub(overlapWorld(), async gh => {
      assert.equal((await cli(['resolve'], gh, { PUBLISH_RUN_ID: '30' })).code, 1);
      assert.equal((await cli(['resolve'], gh, { EVENT_NAME: 'workflow_run' })).code, 1);
      assert.equal((await cli(['resolve'], gh, { EVENT_NAME: 'workflow_run', PUBLISH_RUN_ID: '30', SOURCE_SHA: sha(3) })).code, 1);
      assert.equal((await cli(['resolve'], gh, { EVENT_NAME: 'workflow_dispatch', PUBLISH_RUN_ID: '30' })).code, 1);
      assert.equal((await cli(['resolve'], gh, { EVENT_NAME: 'workflow_run', PUBLISH_RUN_ID: '30', DRY_RUN: 'true' })).code, 1);
      const noToken = await cli(['resolve'], gh, { EVENT_NAME: 'workflow_run', PUBLISH_RUN_ID: '30', GITHUB_TOKEN: undefined });
      assert.equal(noToken.code, 1);
      assert.match(noToken.stderr, /GITHUB_TOKEN is required/);
      assert.equal(gh.state.calls.length, 0, 'GitHub is not asked before the inputs are accepted');
    });
  });

  test('recheck: proceed, skip and refuse, reading the staging host', async () => {
    const staging = await startStaging(live(5));
    try {
      await withGitHub(overlapWorld(), async gh => {
        const forward = await cli(['recheck'], gh, { EVENT_NAME: 'workflow_run', SOURCE_SHA: sha(5), POII_WEB_BASE_URL: staging.url });
        assert.deepEqual([forward.code, forward.outputs], [0, { proceed: 'true' }], forward.stderr);
        assert.match(forward.stdout, new RegExp(`Staging reports version: ${sha(5)}`));
        const behind = await cli(['recheck'], gh, { EVENT_NAME: 'workflow_run', SOURCE_SHA: sha(3), POII_WEB_BASE_URL: staging.url });
        assert.deepEqual([behind.code, behind.outputs], [0, { proceed: 'false' }]);
        const refused = await cli(['recheck'], gh, { EVENT_NAME: 'workflow_dispatch', SOURCE_SHA: sha(3), POII_WEB_BASE_URL: staging.url });
        assert.deepEqual([refused.code, refused.outputs], [1, {}]);
        assert.doesNotMatch(everything(behind) + everything(refused), /MUST-NOT-BE-PRINTED/);
        assert.equal((await cli(['recheck'], gh, { EVENT_NAME: 'workflow_run', SOURCE_SHA: sha(5), POII_WEB_BASE_URL: 'http://staging.example.org' })).code, 1);
        assert.equal((await cli(['nonsense'], gh, { EVENT_NAME: 'workflow_run' })).code, 1);
      });
    } finally {
      await staging.close();
    }
  });
});

describe('deploy-staging.yml keeps the properties the policy relies on', () => {
  const yml = readFileSync(WORKFLOW, 'utf8');
  const gate = yml.slice(yml.indexOf('\n  gate:'), yml.indexOf('\n  deploy:'));
  const deploy = yml.slice(yml.indexOf('\n  deploy:'));
  const steps = deploy.split('\n      - ').slice(1);
  const stepIndex = needle => steps.findIndex(step => step.includes(needle));

  test('starts only after the publish workflow on main or by hand, never from a pull request or a push', () => {
    const on = yml.slice(yml.indexOf('\non:'), yml.indexOf('\npermissions:'));
    assert.match(on, /workflow_run:\n\s+workflows: \["Publish immutable images"\]\n\s+types: \[completed\]\n\s+branches: \[main\]/);
    assert.doesNotMatch(on, /pull_request|push:|schedule:/);
    assert.match(gate, /github\.event\.workflow_run\.head_repository\.full_name == github\.repository/);
  });

  test('the gate has no environment and no secret, and resolves the release with the script, not the run label', () => {
    assert.ok(gate.length > 100);
    assert.doesNotMatch(gate, /environment:/);
    assert.doesNotMatch(gate, /secrets\./);
    assert.match(gate, /run: node infra\/scripts\/staging-release\.mjs resolve/);
    assert.match(gate, /PUBLISH_RUN_ID: \$\{\{ github\.event\.workflow_run\.id \}\}/);
    assert.doesNotMatch(gate, /refusing to guess|run_sha/);
    assert.match(gate, /enabled: \$\{\{ steps\.resolve\.outputs\.enabled \}\}/);
  });

  test('inside the concurrency group the recheck runs before anything is downloaded or Dokploy is touched', () => {
    assert.match(deploy, /concurrency:\n\s+group: deploy-staging\n\s+cancel-in-progress: false/);
    assert.doesNotMatch(yml, /cancel-in-progress: true/);
    const recheck = stepIndex('staging-release.mjs recheck');
    assert.ok(recheck > 0, 'the deploy job runs the recheck');
    assert.match(steps[recheck], /id: fresh/);
    for (const needle of ['actions/download-artifact', 'docker login ghcr.io', 'dokploy-deploy.mjs', 'staging-smoke.sh wait', 'staging-smoke.sh check', 'Write the release manifest', 'actions/upload-artifact']) {
      const index = stepIndex(needle);
      assert.ok(index > recheck, `${needle} comes after the recheck`);
      assert.match(steps[index], /if: steps\.fresh\.outputs\.proceed == 'true'/, `${needle} runs only when the recheck says so`);
    }
  });

  test('the existing release checks stay: artifact source, image patterns and the GHCR sha tags', () => {
    assert.match(deploy, /\[ "\$source" = "\$SOURCE_SHA" \]/);
    assert.match(deploy, /ghcr\\\.io\/wb-devworld\/poii-api@sha256:\[0-9a-f\]\{64\}/);
    assert.match(deploy, /imagetools inspect "ghcr\.io\/wb-devworld\/\$1:sha-\$SOURCE_SHA"/);
  });

  test('asks for no write permission, and no secret is passed on a command line or echoed', () => {
    assert.doesNotMatch(yml, /:\s*write\b/);
    for (const line of yml.split('\n').filter(line => line.includes('secrets.'))) {
      assert.match(line, /^\s+(HAS_URL|HAS_TOKEN|HAS_COMPOSE|DOKPLOY_URL|DOKPLOY_TOKEN|DOKPLOY_COMPOSE_ID): \$\{\{ secrets\.[A-Z_]+( != '')? \}\}$/, line);
    }
  });
});
