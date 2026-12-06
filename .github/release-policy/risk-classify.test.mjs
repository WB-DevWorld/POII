// Runs the classify script of .github/workflows/risk-classify.yml itself, as actions/github-script would, against
// a mocked GitHub. Nothing talks to GitHub. Run: node --test ".github/release-policy/*.test.mjs"
// The cases come from 2026-12-02: #156 (an approval's run re-ran two earlier runs and one cancelled the other)
// and #158 (the owner's review reached GitHub's workflows four and a half minutes late; a failed run stayed red
// until it was re-run by hand).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { gatedClasses, loadPolicy, repoRoot } from './check-coverage.mjs';

const yml = readFileSync(join(repoRoot, '.github', 'workflows', 'risk-classify.yml'), 'utf8');

/** The `script: |` block of the classify step, unindented. */
function classifyScript() {
  const lines = yml.split('\n');
  const start = lines.findIndex(line => line === '          script: |');
  assert.ok(start > 0, 'risk-classify.yml has the github-script block');
  const body = [];
  for (const line of lines.slice(start + 1)) {
    if (line.trim() !== '' && !line.startsWith('            ')) break;
    body.push(line.slice(12));
  }
  return body.join('\n');
}
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
const script = new AsyncFunction('github', 'context', 'core', 'require', classifyScript());

const HEAD = '0bc6c46a6bc34865997b33962033bdaa5c27f2f3';
const OLDER = '37c3bc33a52c64c429e2f8616c124064b6215b7f';
const owner = { login: 'wbdevworld', type: 'User' };
const codeql = { login: 'github-advanced-security[bot]', type: 'Bot' };
const APPROVED = [{ user: codeql, state: 'COMMENTED', commit_id: HEAD }, { user: owner, state: 'APPROVED', commit_id: HEAD }];
const GATED_FILES = [{ filename: '.github/dependabot.yml' }];
const ROUTINE_FILES = [{ filename: 'apps/web/src/app/page.tsx' }];

/** A classify check run on the head; its job id is the run id * 10. */
const check = (runId, conclusion, extra = {}) => ({
  id: runId * 10, name: 'classify', head_sha: HEAD, status: conclusion ? 'completed' : 'in_progress', conclusion, app: { slug: 'github-actions' }, ...extra,
});
const classifyRun = (id, event, conclusion, extra = {}) => ({ id, path: '.github/workflows/risk-classify.yml', head_sha: HEAD, event, conclusion, ...extra });

/**
 * Runs the script. `checks` are the head's classify check runs, `runs` the workflow runs by id. `refuse(runId)`
 * returns an HTTP status to throw for that re-run; `listFails` makes the check-run lookup throw. `changedFiles` is
 * the payload's count of changed files (a review payload has none); `countOnGet` is what pulls.get answers
 * (default: as many as are listed).
 */
async function classify({ event = 'pull_request_review', runId = 1, files = GATED_FILES, labels = ['risk:gated'], labelsNow = labels, draftNow = false, headNow = HEAD, reviews = APPROVED, checks = [], runs = [], refuse, listFails, changedFiles, countOnGet = files.length } = {}) {
  const calls = { reruns: [], lookups: 0, labelsAdded: [], gets: 0 };
  const byId = new Map(runs.map(r => [r.id, r]));
  const httpError = status => Object.assign(new Error(`HTTP ${status}`), { status });
  const rest = {
    pulls: {
      listFiles: async () => ({ data: files }),
      listReviews: async () => ({ data: reviews }),
      get: async params => {
        calls.gets += 1;
        assert.equal(params.pull_number, 156);
        return { data: { number: 156, changed_files: countOnGet, labels: labelsNow.map(name => ({ name })), draft: draftNow, head: { sha: headNow } } };
      },
    },
    issues: {
      getLabel: async () => ({ data: {} }),
      createLabel: async () => ({ data: {} }),
      addLabels: async ({ labels: added }) => { calls.labelsAdded.push(...added); return { data: [] }; },
      removeLabel: async () => ({ data: {} }),
    },
    checks: {
      listForRef: async params => {
        calls.lookups += 1;
        assert.deepEqual([params.ref, params.check_name, params.filter], [HEAD, 'classify', 'latest']);
        if (listFails) throw httpError(listFails);
        return { data: checks };
      },
    },
    actions: {
      getJobForWorkflowRun: async ({ job_id }) => ({ data: { id: job_id, run_id: job_id / 10 } }),
      getWorkflowRun: async ({ run_id }) => {
        if (!byId.has(run_id)) throw httpError(404);
        return { data: byId.get(run_id) };
      },
      reRunWorkflowFailedJobs: async ({ run_id }) => {
        const status = refuse?.(run_id);
        if (status) throw httpError(status);
        calls.reruns.push(run_id);
        return { data: {} };
      },
      listWorkflowRuns: async () => assert.fail('the filtered run list must not be used'),
    },
  };
  const github = { rest, paginate: async (fn, params) => (await fn(params)).data };
  const context = {
    repo: { owner: 'WB-DevWorld', repo: 'POII' },
    eventName: event,
    runId,
    payload: { pull_request: { number: 156, head: { sha: HEAD }, labels: labels.map(name => ({ name })), ...(changedFiles === undefined ? {} : { changed_files: changedFiles }) } },
  };
  const core = {
    text: '', failed: null, outputs: {},
    summary: { addRaw(text) { core.text += text; return this; }, async write() {} },
    setFailed(message) { core.failed = message; },
    setOutput(name, value) { core.outputs[name] = value; },
  };
  const requireShim = name => {
    assert.equal(name, 'fs');
    return { readFileSync: (path, encoding) => readFileSync(join(repoRoot, path), encoding) };
  };
  await script(github, context, core, requireShim);
  return { ...calls, failed: core.failed, risk: core.outputs.risk, automerge: core.outputs.automerge, summary: core.text };
}

describe('risk-classify.yml classify script (GitHub MOCKED)', () => {
  test('#156: once approved, every other failed or cancelled classify run on the head is re-run', async () => {
    const result = await classify({
      runId: 46902783288,
      checks: [check(46902648811, 'cancelled'), check(46902651902, 'failure'), check(46902783288, null)],
      runs: [classifyRun(46902648811, 'pull_request', 'cancelled'), classifyRun(46902651902, 'pull_request', 'failure')],
    });
    assert.equal(result.failed, null);
    assert.equal(result.risk, 'gated');
    assert.deepEqual(result.reruns, [46902648811, 46902651902]);
    assert.match(result.summary, /approved on this head by @wbdevworld/);
    assert.match(result.summary, /re-running classify run 46902648811 \(pull_request, cancelled\)/);
  });

  test('#158: a run re-run by hand heals the rest too, including a failed run from an earlier review', async () => {
    const result = await classify({
      event: 'pull_request',
      runId: 46910571766,
      checks: [check(46910571766, null), check(46910857431, 'failure'), check(46925867935, 'success')],
      runs: [classifyRun(46910857431, 'pull_request_review', 'failure')],
    });
    assert.equal(result.failed, null);
    assert.deepEqual(result.reruns, [46910857431]);
  });

  test('without the approval on the head it fails and re-runs nothing', async () => {
    for (const reviews of [[], [{ user: codeql, state: 'COMMENTED', commit_id: HEAD }], [{ user: owner, state: 'APPROVED', commit_id: OLDER }]]) {
      const result = await classify({ reviews, checks: [check(5, 'failure')], runs: [classifyRun(5, 'pull_request', 'failure')] });
      assert.match(result.failed, /Gated PR without the required approval/);
      assert.equal(result.lookups, 0);
      assert.deepEqual(result.reruns, []);
    }
  });

  test('only completed, failed, cancelled or timed-out classify runs of this workflow on this head are re-run', async () => {
    const result = await classify({
      checks: [
        check(11, 'success'),
        check(12, null),
        check(13, 'failure', { app: { slug: 'some-other-app' } }),
        check(14, 'failure'),
        check(15, 'failure'),
        check(16, 'timed_out'),
        check(17, 'neutral'),
        check(1, 'failure'),
      ],
      runs: [
        classifyRun(14, 'pull_request', 'failure', { path: '.github/workflows/ci.yml' }),
        classifyRun(15, 'pull_request', 'failure', { head_sha: OLDER }),
        classifyRun(16, 'pull_request_review', 'timed_out'),
      ],
    });
    assert.equal(result.failed, null);
    assert.deepEqual(result.reruns, [16], 'never this run (1), another workflow (14), another head (15) or a passed one');
  });

  test('a re-run GitHub refuses is reported and does not fail the check; the others are still re-run', async () => {
    const result = await classify({
      checks: [check(21, 'failure'), check(22, 'cancelled')],
      runs: [classifyRun(21, 'pull_request', 'failure'), classifyRun(22, 'pull_request', 'cancelled')],
      refuse: id => (id === 21 ? 403 : 0),
    });
    assert.equal(result.failed, null);
    assert.deepEqual(result.reruns, [22]);
    assert.match(result.summary, /could not re-run classify run 21 \(HTTP 403\): re-run its failed job by hand/);
  });

  test('when the check runs cannot be read, that is reported and the check still passes', async () => {
    const result = await classify({ listFails: 502 });
    assert.equal(result.failed, null);
    assert.equal(result.risk, 'gated');
    assert.match(result.summary, /could not look for other classify runs on this head \(HTTP 502\)/);
  });

  test('a routine PR: its passing run re-runs a classify run that a newer event cancelled on the same head', async () => {
    const result = await classify({
      event: 'pull_request', files: ROUTINE_FILES, labels: [], reviews: [],
      checks: [check(31, 'cancelled')], runs: [classifyRun(31, 'pull_request', 'cancelled')],
    });
    assert.equal(result.failed, null);
    assert.equal(result.risk, 'routine');
    assert.deepEqual(result.labelsAdded, ['risk:routine']);
    assert.deepEqual(result.reruns, [31]);
  });
});

// GitHub lists a renamed or copied file under its new path, with the old one in `previous_filename`, and a removed
// file under the path it was removed from. Before this, only `filename` was classed, so a routine PR could move a
// gated file to a routine path and never wait for the owner.
describe('risk-classify.yml: a renamed, copied or removed file counts by every path it touches (GitHub MOCKED)', () => {
  const GATED = 'apps/api/src/auth/settings.ts';
  const CLASS = 'identity-auth-permissions-tokens';
  const ROUTINE = 'apps/web/src/lib/settings.ts';
  const ROUTINE_TOO = 'apps/web/src/lib/preferences.ts';
  const unapproved = files => classify({ event: 'pull_request', files, labels: [], reviews: [] });

  test('the sample paths are gated and routine under the policy, as these tests take them', () => {
    const policy = loadPolicy();
    assert.ok(gatedClasses(GATED, policy).includes(CLASS), `${GATED} is in ${CLASS}`);
    assert.deepEqual(gatedClasses(ROUTINE, policy), []);
    assert.deepEqual(gatedClasses(ROUTINE_TOO, policy), []);
  });

  test('a gated file renamed to a routine path is gated, and the summary shows it as old → new', async () => {
    const result = await unapproved([{ filename: ROUTINE, previous_filename: GATED, status: 'renamed' }]);
    assert.equal(result.risk, 'gated');
    assert.deepEqual(result.labelsAdded, ['risk:gated']);
    assert.match(result.failed, /Gated PR without the required approval/);
    assert.ok(result.summary.includes(`- \`${CLASS}\`: \`${GATED}\` → \`${ROUTINE}\`\n`), result.summary);
  });

  test('a gated file copied to a routine path is gated', async () => {
    const result = await unapproved([{ filename: ROUTINE, previous_filename: GATED, status: 'copied' }]);
    assert.equal(result.risk, 'gated');
    assert.ok(result.summary.includes(`\`${GATED}\` → \`${ROUTINE}\``), result.summary);
  });

  test('a routine file renamed to a gated path is gated', async () => {
    const result = await unapproved([{ filename: GATED, previous_filename: ROUTINE, status: 'renamed' }]);
    assert.equal(result.risk, 'gated');
    assert.match(result.failed, /Gated PR without the required approval/);
    assert.ok(result.summary.includes(`- \`${CLASS}\`: \`${ROUTINE}\` → \`${GATED}\`\n`), result.summary);
  });

  test('a routine file renamed to another routine path stays routine', async () => {
    const result = await unapproved([
      { filename: ROUTINE_TOO, previous_filename: ROUTINE, status: 'renamed' },
      { filename: 'apps/web/src/app/page.tsx', status: 'modified' },
    ]);
    assert.equal(result.failed, null);
    assert.equal(result.risk, 'routine');
    assert.deepEqual(result.labelsAdded, ['risk:routine']);
    assert.match(result.summary, /No gated path touched/);
  });

  test('a removed gated file is gated, shown by the path it was removed from', async () => {
    const result = await unapproved([{ filename: GATED, status: 'removed' }]);
    assert.equal(result.risk, 'gated');
    assert.deepEqual(result.labelsAdded, ['risk:gated']);
    assert.match(result.failed, /Gated PR without the required approval/);
    assert.ok(result.summary.includes(`- \`${CLASS}\`: \`${GATED}\`\n`), result.summary);
  });
});

// GitHub lists at most 3000 files of a PR. Before this, a PR with more was classed by the files listed alone, so a
// gated file past them was never seen.
describe('risk-classify.yml: a PR whose changed files GitHub did not all list is gated (GitHub MOCKED)', () => {
  const routineFiles = count => Array.from({ length: count }, (_, i) => ({ filename: `apps/web/src/app/notes/page-${i}.tsx`, status: 'added' }));
  const why = (listed, total) => `- GitHub listed ${listed} of ${total} changed files; the rest could not be checked, so this waits for the owner\n`;

  test('the sample files are routine under the policy, as these tests take them', () => {
    const policy = loadPolicy();
    for (const { filename } of [...routineFiles(2), ...ROUTINE_FILES]) assert.deepEqual(gatedClasses(filename, policy), [], filename);
  });

  test('a pull_request payload that counts more files than GitHub listed is gated, and the summary says why', async () => {
    const result = await classify({ event: 'pull_request', files: routineFiles(3000), changedFiles: 3001, labels: [], reviews: [] });
    assert.equal(result.gets, 1, 'the payload carries the count; the PR is read once, for its labels and draft state');
    assert.equal(result.risk, 'gated');
    assert.deepEqual(result.labelsAdded, ['risk:gated']);
    assert.match(result.failed, /Gated PR without the required approval/);
    assert.ok(result.summary.includes(why(3000, 3001)), result.summary);
  });

  test('a review payload has no count: it is asked for, and a count above the listing is gated until the owner approves', async () => {
    const waiting = await classify({ files: ROUTINE_FILES, countOnGet: 2, labels: [], reviews: [] });
    assert.equal(waiting.gets, 1);
    assert.equal(waiting.risk, 'gated');
    assert.match(waiting.failed, /Gated PR without the required approval/);
    assert.ok(waiting.summary.includes(why(1, 2)), waiting.summary);
    const approved = await classify({ files: ROUTINE_FILES, countOnGet: 2, labels: ['risk:gated'] });
    assert.equal(approved.risk, 'gated');
    assert.equal(approved.failed, null);
  });

  test('a count GitHub does not give is gated too', async () => {
    const result = await classify({ files: ROUTINE_FILES, countOnGet: null, labels: [], reviews: [] });
    assert.equal(result.risk, 'gated');
    assert.ok(result.summary.includes(why(1, 'an unknown number of')), result.summary);
  });

  test('a listing as long as the count is classed as before', async () => {
    for (const options of [
      { event: 'pull_request', files: routineFiles(3000), changedFiles: 3000 },
      { event: 'pull_request', files: ROUTINE_FILES, changedFiles: 1 },
      { event: 'pull_request_review', files: ROUTINE_FILES, countOnGet: 1 },
    ]) {
      const result = await classify({ ...options, labels: [], reviews: [] });
      assert.equal(result.failed, null);
      assert.equal(result.risk, 'routine');
      assert.deepEqual(result.labelsAdded, ['risk:routine']);
      assert.doesNotMatch(result.summary, /GitHub listed/);
      assert.match(result.summary, /No gated path touched/);
    }
  });
});

// 2026-12-06, #279: the PR was opened, then raised to gated by a label a moment later. When the owner approved it,
// the review's run re-ran the first "opened" run, and a re-run replays its first payload, which had no label yet. It
// classed the PR routine, labelled it so and turned auto-merge on, and GitHub merged it outside the merge chain.
describe('risk-classify.yml: labels and the draft state are read from the PR as it is now (GitHub MOCKED)', () => {
  test('#279: a re-run whose payload predates the risk:gated label still classes the PR gated, and never turns auto-merge on', async () => {
    const result = await classify({ event: 'pull_request', files: ROUTINE_FILES, labels: [], labelsNow: ['risk:gated'] });
    assert.equal(result.risk, 'gated');
    assert.equal(result.automerge, 'false');
    assert.deepEqual(result.labelsAdded, []);
    assert.match(result.summary, /raised to gated by label/);
    assert.equal(result.failed, null, 'approved on this head');
  });

  test('a routine PR that is not a draft, classed on its current head, turns auto-merge on', async () => {
    const result = await classify({ event: 'pull_request', files: ROUTINE_FILES, labels: [], reviews: [] });
    assert.equal(result.risk, 'routine');
    assert.equal(result.automerge, 'true');
  });

  test('a routine PR that is a draft now does not, whatever the payload said', async () => {
    const result = await classify({ event: 'pull_request', files: ROUTINE_FILES, labels: [], reviews: [], draftNow: true });
    assert.equal(result.risk, 'routine');
    assert.equal(result.automerge, 'false');
  });

  test('a run for an older head (a re-run, or one overtaken by a push) does not', async () => {
    const result = await classify({ event: 'pull_request', files: ROUTINE_FILES, labels: [], reviews: [], headNow: OLDER });
    assert.equal(result.risk, 'routine');
    assert.equal(result.automerge, 'false');
  });
});
