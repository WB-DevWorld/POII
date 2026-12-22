// Tests for main-ci-catchup.sh. `gh` is MOCKED: a stand-in on PATH answers from a scenario file and records
// every call, so the order of the workflows the script starts can be checked. Nothing talks to GitHub.
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./main-ci-catchup.sh', import.meta.url));
const REPO = 'example/poii';
const SHA = 'a'.repeat(40);
const NEWER = 'b'.repeat(40);

// The stand-in for `gh`. It reads and rewrites the scenario file named by FAKE_GH_STATE.
const FAKE_GH = String.raw`
import { readFileSync, writeFileSync } from 'node:fs';
const file = process.env.FAKE_GH_STATE;
const state = JSON.parse(readFileSync(file, 'utf8'));
const args = process.argv.slice(2);
const line = args.join(' ');
state.calls.push(line);
const done = (out, code = 0) => { writeFileSync(file, JSON.stringify(state)); if (out !== '') process.stdout.write(out + '\n'); process.exit(code); };
const field = name => { const hit = args.find(a => a.startsWith(name + '=')); return hit ? hit.slice(name.length + 1) : undefined; };
const path = args.find(a => a.startsWith('repos/')) ?? '';
if (args[0] === 'workflow' && args[1] === 'run') {
  state.started.push(args[2] + (field('source_sha') ? ' source_sha=' + field('source_sha') : ''));
  // Recent gh prints the started run's URL when GitHub returns the run's details; older gh prints nothing.
  const run = state.runs[args[2]];
  const repo = args[args.indexOf('--repo') + 1];
  done(state.printUrls && run ? ['Created workflow_dispatch event for ' + args[2] + ' at main', 'https://github.com/' + repo + '/actions/runs/' + run.id].join(String.fromCharCode(10)) : '');
}
if (args[0] !== 'api') done('unexpected gh call: ' + line, 1);
if (/\/pulls\/\d+$/.test(path)) done(state.pr);
if (path.endsWith('/commits/main')) {
  if (line.includes('committer')) done(state.head + '\t' + state.committed);
  const next = state.laterHeads.length ? state.laterHeads.shift() : state.head;
  done(next);
}
if (path.endsWith('/actions/artifacts')) done(String(state.released));
const runs = /\/actions\/workflows\/([^/]+)\/runs$/.exec(path);
if (runs) {
  if (field('event') === 'workflow_dispatch') {
    // The filtered run list lags behind: it answers empty for the first listLag looks per workflow.
    state.listLooks[runs[1]] = (state.listLooks[runs[1]] ?? 0) + 1;
    if (state.listLooks[runs[1]] <= state.listLag) done('');
    const run = state.runs[runs[1]];
    done(run && state.started.some(s => s.startsWith(runs[1])) ? String(run.id) : '');
  }
  // The CI runs of the head are counted through the commit's check runs, never through this list.
  done('the filtered run list must not be used to count CI runs: ' + line, 1);
}
// The head commit's check runs, one job per workflow run: ci.count CI runs (the newest is described by ci,
// earlier ones are passed push runs) and always a CodeQL run, listed oldest first.
const ci = state.ci;
if (/\/commits\/[0-9a-f]{40}\/check-runs$/.test(path)) {
  if (state.ciAnswer !== undefined) done(state.ciAnswer);
  const jobs = [];
  for (let i = ci.count - 1; i >= 0; i -= 1) jobs.push(9001 + i * 10);
  jobs.push(9901);
  done(jobs.join('\t'));
}
const job = /\/actions\/jobs\/(\d+)$/.exec(path);
if (job) done(String(Number(job[1]) - 1));
const one = /\/actions\/runs\/(\d+)$/.exec(path);
// The newest CI run of the head (9000), read by id while it is waited for: answers from ciPolls.
if (one && Number(one[1]) === 9000 && !line.includes('.path')) {
  const answer = state.ciPolls.length > 1 ? state.ciPolls.shift() : state.ciPolls[0];
  done(answer.replace(' ', '\t'));
}
if (one && Number(one[1]) >= 9000) {
  const id = Number(one[1]);
  if (id === 9900) done(['.github/workflows/codeql.yml', 'main', '2026-01-01T00:30:00Z', 'push', 'someone', 'completed', 'success'].join('\t'));
  const i = (id - 9000) / 10;
  if (i === 0) done(['.github/workflows/ci.yml', 'main', state.ciCreated ?? '2026-01-01T00:59:00Z', ci.event, ci.actor, ci.status, ci.conclusion].join('\t'));
  done(['.github/workflows/ci.yml', 'main', '2026-01-01T00:0' + i + ':00Z', 'push', 'someone', 'completed', 'success'].join('\t'));
}
if (one) {
  const run = Object.values(state.runs).find(r => String(r.id) === one[1]);
  const answer = run.polls.length > 1 ? run.polls.shift() : run.polls[0];
  done(answer.replace(' ', '\t'));
}
done('unexpected gh api call: ' + line, 1);
`;

let dir;
before(() => {
  dir = mkdtempSync(join(tmpdir(), 'poii-catchup-test-'));
  writeFileSync(join(dir, 'fake-gh.mjs'), FAKE_GH);
  writeFileSync(join(dir, 'gh'), '#!/usr/bin/env bash\nexec node "$FAKE_GH_JS" "$@"\n', { mode: 0o755 });
});
after(() => rmSync(dir, { recursive: true, force: true }));

const NO_RUN = { count: 0, event: '-', actor: '-', status: '-', conclusion: '-' };
const PUSHED = { count: 1, event: 'push', actor: 'someone', status: 'in_progress', conclusion: '-' };
const tokenCi = (status, conclusion) => ({ count: 1, event: 'workflow_dispatch', actor: 'github-actions[bot]', status, conclusion });
const passing = id => ({ id, polls: ['in_progress none', 'completed success'] });
const ALL_PASS = { 'ci.yml': passing(101), 'publish.yml': passing(102), 'deploy-staging.yml': passing(103) };

let counter = 0;
function run(scenario, env = {}, ms = 60_000) {
  const stateFile = join(dir, `state-${counter++}.json`);
  const summaryFile = join(dir, `summary-${counter}.md`);
  writeFileSync(stateFile, JSON.stringify({
    head: SHA, committed: '2026-01-01T00:00:00Z', laterHeads: [], pr: 'auto-merged', ci: NO_RUN, released: 0, runs: ALL_PASS,
    printUrls: false, listLag: 0, ciPolls: ['completed success'], ...scenario, calls: [], started: [], listLooks: {},
  }));
  const fullEnv = {
    PATH: `${dir}${delimiter}${process.env.PATH}`,
    SystemRoot: process.env.SystemRoot ?? '',
    FAKE_GH_JS: join(dir, 'fake-gh.mjs'),
    FAKE_GH_STATE: stateFile,
    GITHUB_STEP_SUMMARY: summaryFile,
    CATCHUP_NO_SLEEP: '1',
    GH_TOKEN: 'not-a-token',
    REPO,
    EVENT: 'workflow_run',
    PR_NUMBER: '7',
    STAGING_ENABLED: 'true',
    PRODUCTION_ENABLED: '',
    ...env,
  };
  return new Promise(resolve => {
    execFile('bash', [SCRIPT], { env: fullEnv, timeout: ms }, (error, stdout, stderr) => {
      const state = JSON.parse(readFileSync(stateFile, 'utf8'));
      resolve({ code: error ? error.code ?? 1 : 0, stdout, stderr, started: state.started, calls: state.calls });
    });
  });
}

describe('main-ci-catchup.sh (gh MOCKED)', () => {
  test('after an auto-merge with no CI run it starts CI, the publish and the staging deploy, in that order, and stops while production is off', async () => {
    const result = await run({});
    assert.equal(result.code, 0, result.stdout + result.stderr);
    assert.deepEqual(result.started, ['ci.yml', 'publish.yml', `deploy-staging.yml source_sha=${SHA}`]);
    assert.match(result.stdout, /PR #7 was merged by auto-merge/);
    assert.match(result.stdout, /CI run \[101\].* succeeded/);
    assert.match(result.stdout, /Publish immutable images run \[102\].* succeeded/);
    assert.match(result.stdout, /Deploy staging run \[103\].* succeeded/);
    assert.match(result.stdout, /Production deploys are switched off/);
  });

  test('with production switched on it also starts Deploy production for the same commit and does not wait for it', async () => {
    const result = await run({}, { PRODUCTION_ENABLED: 'true' });
    assert.equal(result.code, 0, result.stdout + result.stderr);
    assert.deepEqual(result.started, ['ci.yml', 'publish.yml', `deploy-staging.yml source_sha=${SHA}`, `deploy-production.yml source_sha=${SHA}`]);
  });

  test('a pull request merged by a person, one that is not auto-merging, and one still waiting start nothing', async () => {
    for (const [pr, words] of [['merged-by-someone', /that push starts CI itself/], ['no-auto-merge', /is not auto-merging/], ['closed', /is not auto-merging/], ['waiting', /has not merged yet/]]) {
      const result = await run({ pr });
      assert.equal(result.code, 0, pr + result.stdout + result.stderr);
      assert.deepEqual(result.started, [], pr);
      assert.match(result.stdout, words);
    }
  });

  test('a head commit that already has a CI run from a push is left alone, on every event', async () => {
    for (const env of [{}, { EVENT: 'schedule', PR_NUMBER: '' }, { EVENT: 'workflow_dispatch', PR_NUMBER: '' }]) {
      const result = await run({ ci: PUSHED }, env);
      assert.equal(result.code, 0, result.stdout + result.stderr);
      assert.deepEqual(result.started, []);
      assert.match(result.stdout, /already has a CI run\. Nothing to do/);
    }
  });

  test('a finished run that names no pull request falls back to the head of main and starts the chain when it has no CI run', async () => {
    const result = await run({}, { PR_NUMBER: '' });
    assert.equal(result.code, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /names no pull request/);
    assert.deepEqual(result.started, ['ci.yml', 'publish.yml', `deploy-staging.yml source_sha=${SHA}`]);
  });

  test('a later run repairs a broken chain: a passed CI run started with the workflow token and no images continues at the publish step', async () => {
    const result = await run({ ci: tokenCi('completed', 'success'), released: 0 }, { EVENT: 'schedule', PR_NUMBER: '' });
    assert.equal(result.code, 0, result.stdout + result.stderr);
    assert.deepEqual(result.started, ['publish.yml', `deploy-staging.yml source_sha=${SHA}`]);
    assert.match(result.stdout, /Continuing at the publish step/);
  });

  test('a token-started CI run that already has images, or failed, starts nothing', async () => {
    const cases = [
      [{ ci: tokenCi('completed', 'success'), released: 1 }, /already has CI and published images/],
      [{ ci: tokenCi('completed', 'failure') }, /ended as `failure`\. Nothing is published/],
    ];
    for (const [scenario, words] of cases) {
      const result = await run(scenario, { EVENT: 'schedule', PR_NUMBER: '' });
      assert.equal(result.code, 0, result.stdout + result.stderr);
      assert.deepEqual(result.started, []);
      assert.match(result.stdout, words);
    }
  });

  test('when CI fails the chain stops with an error and nothing is published', async () => {
    const result = await run({ runs: { ...ALL_PASS, 'ci.yml': { id: 101, polls: ['in_progress none', 'completed failure'] } } });
    assert.equal(result.code, 1);
    assert.deepEqual(result.started, ['ci.yml']);
    assert.match(result.stdout, /CI run \[101\].* ended as `failure`\. The chain stops here/);
  });

  // A run is looked at every 20 seconds (CATCHUP_NO_SLEEP skips the sleep, not the count): n looks span n/3 minutes.
  const going = looks => Array(looks).fill('in_progress none');
  // A CI run the catch-up started an hour ago, when the last catch-up handed the wait over.
  const anHourAgo = () => new Date(Date.now() - 61 * 60_000).toISOString();
  const reads = (calls, id) => calls.filter(call => call.includes(`repos/${REPO}/actions/runs/${id} `) && call.includes('[.status,')).length;

  test('CI that takes 33 minutes is still waited for, then the images are published and staging deployed', async () => {
    // 2026-12-15: CI run 49564024675 of #365 took 33 minutes; the 30-minute wait of the time gave up on it.
    const result = await run({ runs: { ...ALL_PASS, 'ci.yml': { id: 101, polls: [...going(99), 'completed success'] } } }, {}, 120_000);
    assert.equal(result.code, 0, result.stdout + result.stderr);
    assert.deepEqual(result.started, ['ci.yml', 'publish.yml', `deploy-staging.yml source_sha=${SHA}`]);
    assert.match(result.stdout, /CI run \[101\].* succeeded/);
    assert.equal(reads(result.calls, 101), 100);
  });

  test('CI still going after 60 minutes: a new catch-up run is started to wait on, nothing is published, and the job ends without error', async () => {
    const result = await run({ runs: { ...ALL_PASS, 'ci.yml': { id: 101, polls: going(1) } } }, {}, 120_000);
    assert.equal(result.code, 0, result.stdout + result.stderr);
    assert.deepEqual(result.started, ['ci.yml', 'main-ci-catchup.yml']);
    assert.match(result.stdout, /CI run \[101\].* did not finish within 60 minutes\. A new catch-up run on main waits for it\./);
    assert.match(result.stdout, /Started the new catch-up run\. This one ends here\./);
    assert.equal(reads(result.calls, 101), 180, 'looked at for 60 minutes');
  });

  test('a CI run started by an earlier catch-up that is still going is waited for, then the chain goes on at the publish step', async () => {
    const result = await run({ ci: tokenCi('in_progress', '-'), ciCreated: anHourAgo(), ciPolls: [...going(30), 'completed success'] }, { EVENT: 'workflow_dispatch', PR_NUMBER: '' });
    assert.equal(result.code, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /is still running\. Waiting for it/);
    assert.match(result.stdout, /CI run \[9000\].* succeeded/);
    assert.match(result.stdout, /Continuing at the publish step/);
    assert.deepEqual(result.started, ['publish.yml', `deploy-staging.yml source_sha=${SHA}`]);
  });

  test('that waited-for CI run going on past 60 minutes starts one more catch-up run; one that fails stops the chain with an error', async () => {
    const still = await run({ ci: tokenCi('in_progress', '-'), ciCreated: anHourAgo(), ciPolls: going(1) }, { EVENT: 'workflow_dispatch', PR_NUMBER: '' }, 120_000);
    assert.equal(still.code, 0, still.stdout + still.stderr);
    assert.deepEqual(still.started, ['main-ci-catchup.yml']);
    assert.equal(reads(still.calls, 9000), 180);
    const failed = await run({ ci: tokenCi('in_progress', '-'), ciCreated: anHourAgo(), ciPolls: ['in_progress none', 'completed failure'] }, { EVENT: 'schedule', PR_NUMBER: '' });
    assert.equal(failed.code, 1);
    assert.deepEqual(failed.started, []);
    assert.match(failed.stdout, /CI run \[9000\].* ended as `failure`\. The chain stops here/);
  });

  test('a CI run going for more than three hours is not waited for again: the job fails and starts nothing', async () => {
    const result = await run({ ci: tokenCi('in_progress', '-'), ciCreated: new Date(Date.now() - 181 * 60_000).toISOString() }, { EVENT: 'workflow_dispatch', PR_NUMBER: '' });
    assert.equal(result.code, 1);
    assert.deepEqual(result.started, []);
    assert.match(result.stdout, /has been going for more than three hours\. The chain stops here/);
    assert.equal(reads(result.calls, 9000), 0);
  });

  test('a publish still going after 30 minutes is still given up, with an error (the deploy, after 45, the same way)', async () => {
    const publish = await run({ runs: { ...ALL_PASS, 'publish.yml': { id: 102, polls: going(1) } } }, {}, 120_000);
    assert.equal(publish.code, 1);
    assert.deepEqual(publish.started, ['ci.yml', 'publish.yml']);
    assert.match(publish.stdout, /Publish immutable images run \[102\].* did not finish within 30 minutes\. The chain stops here\./);
    assert.equal(reads(publish.calls, 102), 90);
  });

  test('when the publish fails nothing is deployed', async () => {
    const result = await run({ runs: { ...ALL_PASS, 'publish.yml': { id: 102, polls: ['completed failure'] } } });
    assert.equal(result.code, 1);
    assert.deepEqual(result.started, ['ci.yml', 'publish.yml']);
  });

  test('when main moves on after CI nothing more is started for the old commit', async () => {
    const result = await run({ laterHeads: [NEWER] });
    assert.equal(result.code, 0, result.stdout + result.stderr);
    assert.deepEqual(result.started, ['ci.yml']);
    assert.match(result.stdout, /main has moved on/);
  });

  test('when main moves on after the publish nothing is deployed for the old commit', async () => {
    const result = await run({ laterHeads: [SHA, NEWER] });
    assert.equal(result.code, 0, result.stdout + result.stderr);
    assert.deepEqual(result.started, ['ci.yml', 'publish.yml']);
    assert.match(result.stdout, /nothing is deployed for this one/);
  });

  test('with staging switched off the chain ends after the publish', async () => {
    const result = await run({}, { STAGING_ENABLED: '' });
    assert.equal(result.code, 0, result.stdout + result.stderr);
    assert.deepEqual(result.started, ['ci.yml', 'publish.yml']);
    assert.match(result.stdout, /Staging deploys are switched off/);
  });

  test('a started run that never appears stops the chain with an error', async () => {
    const result = await run({ runs: { 'ci.yml': passing(101) } });
    assert.equal(result.code, 1);
    assert.deepEqual(result.started, ['ci.yml', 'publish.yml']);
    assert.match(result.stdout, /did not appear within ten minutes/);
  });

  test('when gh prints the started run, each step is followed by its run id and the run list is never searched', async () => {
    // 2026-12-02: the run list did not show the publish run 46922573180 within three minutes of its start.
    const result = await run({ printUrls: true, listLag: 1000 }, { PRODUCTION_ENABLED: 'true' });
    assert.equal(result.code, 0, result.stdout + result.stderr);
    assert.deepEqual(result.started, ['ci.yml', 'publish.yml', `deploy-staging.yml source_sha=${SHA}`, `deploy-production.yml source_sha=${SHA}`]);
    assert.match(result.stdout, /Publish immutable images run \[102\].* succeeded/);
    assert.ok(!result.calls.some(call => call.includes('event=workflow_dispatch')), 'no run-list search');
    for (const id of [101, 102, 103]) assert.ok(result.calls.some(call => call.includes(`repos/${REPO}/actions/runs/${id}`)), `run ${id} read by id`);
  });

  test('without a printed run, a run list that lags behind for minutes is waited for (up to ten minutes)', async () => {
    const result = await run({ listLag: 40 });
    assert.equal(result.code, 0, result.stdout + result.stderr);
    assert.deepEqual(result.started, ['ci.yml', 'publish.yml', `deploy-staging.yml source_sha=${SHA}`]);
    const late = await run({ listLag: 60 });
    assert.equal(late.code, 1);
    assert.deepEqual(late.started, ['ci.yml']);
    assert.match(late.stdout, /CI: the started run for `a+` did not appear within ten minutes/);
  });

  test('the run-list search starts a minute before the dispatch, so a runner clock ahead of GitHub cannot hide the run', async () => {
    const before = Date.now();
    const result = await run({});
    assert.equal(result.code, 0, result.stdout + result.stderr);
    const since = result.calls.map(call => /created=>=(\S+)/.exec(call)?.[1]).filter(Boolean);
    assert.ok(since.length >= 3);
    for (const stamp of since) {
      const early = before - Date.parse(stamp);
      assert.ok(early >= 50_000 && early <= 120_000, `${stamp} is about a minute before the start`);
    }
  });

  test('the CI runs are counted through the check runs: the newest CI run decides, CodeQL\'s run is not counted', async () => {
    // 2026-12-02: the filtered run list showed no CI run for `bdd887c` five minutes after its push run started.
    const repair = await run({ ci: { ...tokenCi('completed', 'success'), count: 2 }, released: 0 }, { EVENT: 'schedule', PR_NUMBER: '' });
    assert.equal(repair.code, 0, repair.stdout + repair.stderr);
    assert.match(repair.stdout, /Continuing at the publish step/);
    assert.ok(repair.calls.some(call => call.includes(`repos/${REPO}/commits/${SHA}/check-runs`)));
    for (const id of [9000, 9010, 9900]) assert.ok(repair.calls.some(call => call.includes(`repos/${REPO}/actions/runs/${id}`)), `run ${id} read by id`);
    const pushed = await run({ ci: { ...PUSHED, count: 3 } }, { EVENT: 'schedule', PR_NUMBER: '' });
    assert.equal(pushed.code, 0, pushed.stdout + pushed.stderr);
    assert.deepEqual(pushed.started, []);
    assert.match(pushed.stdout, /already has a CI run\. Nothing to do/);
  });

  test('an odd answer about the CI runs is never read as "no run": the job fails and starts nothing', async () => {
    const result = await run({ ciAnswer: 'Not Found' }, { EVENT: 'schedule', PR_NUMBER: '' });
    assert.equal(result.code, 1);
    assert.deepEqual(result.started, []);
    assert.match(result.stdout, /Could not count the CI runs/);
  });
});
