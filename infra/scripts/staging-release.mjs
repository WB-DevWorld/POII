#!/usr/bin/env node
// Decides which published release a "Deploy staging" run deploys, and whether it may deploy it.
// Node 24, no dependencies. Used by .github/workflows/deploy-staging.yml; see
// docs/runbooks/staging-deploy.md and docs/adr/0010-staging-deploy-mechanics.md.
//
// Why this exists: publish.yml runs on `workflow_run` of CI and builds the commit that CI ran for, but
// GitHub labels the publish run itself with the head of main at the moment it starts. When a second merge
// lands while the first is still in CI, the two differ (2026-12-01: the publish run labelled `00dc782`
// built `a6680ae`, and the one labelled `8f6d2b9` built `00dc782`; the old gate refused both). The release
// artifact `poii-release-<sha>` names the commit that was built. That commit is deployed, after it has
// been checked on its own terms below; the run's label only has to contain it.
//
// Subcommands (first argument):
//   resolve   gate job, no secrets: find the release, check it, decide whether to deploy it
//   recheck   deploy job, inside the `deploy-staging` concurrency group, before Dokploy is touched:
//             has main or staging moved past this commit since the gate looked?
//
// Environment:
//   GITHUB_TOKEN         required; read-only use (GET requests only); never printed
//   GITHUB_REPOSITORY    required; owner/name
//   GITHUB_API_URL       optional; default https://api.github.com (https only, except loopback for tests)
//   EVENT_NAME           required; workflow_run (after a publish run) or workflow_dispatch (by hand or by
//                        main-ci-catchup.sh)
//   DRY_RUN              optional; `true` reports what the "never backwards" rules would do and goes on,
//                        because a dry run changes nothing
//   resolve:  PUBLISH_RUN_ID (workflow_run: the publish run that started us) or SOURCE_SHA (workflow_dispatch)
//   recheck:  SOURCE_SHA, POII_WEB_BASE_URL, POII_API_BASE_URL (optional; the same meaning as in staging-smoke.sh)
//
// Rules. A release is deployed only if all of these hold:
//   1. It is the artifact `poii-release-<sha>` of a successful main run of publish.yml in this repository.
//   2. A successful CI run on main exists for exactly that commit (started by a push or by a dispatch, in this
//      repository: the runs publish.yml builds from).
//   3. The commit is on main, and the publish run's own commit is that commit or a later one.
//   4. Never backwards. No later main commit already has a published release (its own deploy follows this
//      one, runs or has run), main is at most MAX_NEWER_COMMITS commits past it, and (recheck only) staging
//      does not already serve a later commit.
// Breaking 1 to 3 stops the run (exit 1). Breaking 4 after a publish run is a skip: the run succeeds and
// deploys nothing. A manual dispatch that would break 4 is refused (exit 1); use the rollback runbook to go
// back on purpose.
//
// Output hygiene: prints SHAs, run ids, commit counts and HTTP status codes only. Commit messages, response
// bodies and the staging host's answers beyond its version are never printed.

import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { ApiError, PromotionError, createApi } from './promotion-class.mjs';

export const PUBLISH_WORKFLOW_PATH = '.github/workflows/publish.yml';
export const CI_WORKFLOW_PATH = '.github/workflows/ci.yml';
const CI_WORKFLOW_FILE = 'ci.yml';
const BASE_BRANCH = 'main';
const CI_EVENTS = ['push', 'workflow_dispatch'];
const SHA = /^[0-9a-f]{40}$/;
const RUN_ID = /^[1-9][0-9]{0,18}$/;
const RELEASE_ARTIFACT = /^poii-release-([0-9a-f]{40})$/;
/**
 * Later main commits searched for a published release. A commit that main has moved further past than this
 * is not deployed automatically: some later commit is (or was) on its way to staging.
 */
export const MAX_NEWER_COMMITS = 30;
const HEALTH_TIMEOUT_MS = 15_000;

/** A condition that stops the run (exit 1): nothing is deployed on a guess. */
export class StagingError extends Error {}

function fail(message) {
  throw new StagingError(message);
}

const short = sha => (typeof sha === 'string' ? sha.slice(0, 12) : '?');
const sameRepo = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const commits = n => `${n} commit${n === 1 ? '' : 's'}`;

function acceptedPublishRun(run, repo) {
  return Boolean(run) && run.path === PUBLISH_WORKFLOW_PATH && run.status === 'completed' && run.conclusion === 'success' &&
    run.head_branch === BASE_BRANCH && SHA.test(String(run.head_sha ?? '')) && sameRepo(run.head_repository?.full_name, repo) &&
    (run.repository === undefined || sameRepo(run.repository?.full_name, repo));
}

async function listRunArtifacts(api, runId) {
  const out = [];
  for (let page = 1; page <= 10; page += 1) {
    const data = await api.get(`/actions/runs/${runId}/artifacts`, { per_page: 100, page });
    if (!Array.isArray(data?.artifacts)) throw new ApiError(`GitHub API /actions/runs/${runId}/artifacts: unexpected shape`);
    out.push(...data.artifacts);
    if (data.artifacts.length < 100) break;
  }
  return out;
}

/**
 * The newest successful main run of publish.yml in this repository that published `poii-release-<sha>`
 * and whose artifact has not expired, or null. The run's own head SHA is not looked at here: a publish run
 * started by CI carries the head of main at that moment, which may be a later commit.
 */
export async function findPublished(api, sha) {
  const name = `poii-release-${sha}`;
  const data = await api.get('/actions/artifacts', { name, per_page: 100 });
  if (!Array.isArray(data?.artifacts)) throw new ApiError('GitHub API /actions/artifacts: unexpected shape');
  const candidates = data.artifacts
    .filter(a => a?.name === name && a.expired !== true && a.workflow_run?.head_branch === BASE_BRANCH && RUN_ID.test(String(a.workflow_run?.id ?? '')))
    .sort((a, b) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')));
  for (const candidate of candidates) {
    const run = await api.get(`/actions/runs/${candidate.workflow_run.id}`);
    if (acceptedPublishRun(run, api.repo)) return run;
  }
  return null;
}

/**
 * The release to deploy.
 *   publishRunId  after a publish run: its single unexpired release artifact, or { found: false } when it
 *                 has none (its images job was skipped).
 *   sourceSha     manual dispatch: the newest unexpired release of that commit.
 * Either way the producing run must be a successful main run of publish.yml in this repository.
 */
export async function findRelease(api, { publishRunId, sourceSha }) {
  if (publishRunId) {
    if (!RUN_ID.test(String(publishRunId))) fail('PUBLISH_RUN_ID must be a run id');
    const releases = (await listRunArtifacts(api, publishRunId)).filter(a => a?.expired !== true && RELEASE_ARTIFACT.test(String(a?.name ?? '')));
    if (releases.length === 0) return { found: false, reason: `Publish run ${publishRunId} produced no release artifact (its images job was skipped). Nothing to deploy.` };
    if (releases.length > 1) fail(`Publish run ${publishRunId} has ${releases.length} release artifacts; expected one`);
    const run = await api.get(`/actions/runs/${publishRunId}`);
    if (!acceptedPublishRun(run, api.repo) || String(run.id) !== String(publishRunId)) {
      fail(`Run ${publishRunId} is not a successful main run of the publish workflow in this repository; nothing is deployed from it`);
    }
    return { found: true, sha: RELEASE_ARTIFACT.exec(releases[0].name)[1], run };
  }
  if (!SHA.test(String(sourceSha ?? ''))) fail('SOURCE_SHA must be a full 40-character lowercase hex SHA');
  const run = await findPublished(api, sourceSha);
  if (!run) fail(`No unexpired artifact poii-release-${sourceSha} from a successful main run of the publish workflow in this repository exists (published only for main commits, kept 90 days)`);
  return { found: true, sha: sourceSha, run };
}

/** True when a successful CI run on main exists for exactly this commit, started by a push or a dispatch in this repository. */
export async function ciPassed(api, sha) {
  const path = `/actions/workflows/${CI_WORKFLOW_FILE}/runs`;
  const data = await api.get(path, { branch: BASE_BRANCH, head_sha: sha, status: 'success', per_page: 100 });
  if (!Array.isArray(data?.workflow_runs)) throw new ApiError(`GitHub API ${path}: unexpected shape`);
  return data.workflow_runs.some(run => run?.path === CI_WORKFLOW_PATH && run.head_sha === sha && run.status === 'completed' && run.conclusion === 'success' &&
    run.head_branch === BASE_BRANCH && CI_EVENTS.includes(run.event) && sameRepo(run.head_repository?.full_name, api.repo) &&
    (run.repository === undefined || sameRepo(run.repository?.full_name, api.repo)));
}

/**
 * How `head` stands to `base` (two SHAs, or a SHA and `main`):
 *   identical  the same commit
 *   ahead      head is a later commit: base is one of its ancestors; `later` lists the commits after base up to
 *              head, oldest first, when there are at most MAX_NEWER_COMMITS of them (null otherwise)
 *   behind     head is an earlier commit: an ancestor of base
 *   diverged   neither
 * Throws ApiError when GitHub does not know a commit or answers in a shape that does not add up.
 */
export async function relate(api, base, head) {
  if (base === head) return { status: 'identical', aheadBy: 0, later: [] };
  const path = `/compare/${base}...${head}`;
  const data = await api.get(path, { per_page: 100, page: 1 });
  const status = data?.status;
  const aheadBy = data?.ahead_by;
  const behindBy = data?.behind_by;
  if (!['identical', 'ahead', 'behind', 'diverged'].includes(status) || !Number.isInteger(aheadBy) || !Number.isInteger(behindBy)) {
    throw new ApiError(`GitHub API ${path}: unexpected shape`);
  }
  const consistent = {
    identical: aheadBy === 0 && behindBy === 0,
    ahead: aheadBy > 0 && behindBy === 0 && data.merge_base_commit?.sha === base,
    behind: aheadBy === 0 && behindBy > 0,
    diverged: aheadBy > 0 && behindBy > 0,
  }[status];
  if (!consistent) throw new ApiError(`GitHub API ${path}: the commit counts do not add up`);
  if (status !== 'ahead') return { status, aheadBy, later: [] };
  if (aheadBy > MAX_NEWER_COMMITS) return { status, aheadBy, later: null };
  const later = Array.isArray(data.commits) ? data.commits.map(commit => commit?.sha) : null;
  if (!later || later.length !== aheadBy || later.some(sha => !SHA.test(String(sha))) || new Set(later).size !== aheadBy || later.includes(base) ||
    (SHA.test(head) && later[later.length - 1] !== head)) {
    throw new ApiError(`GitHub API ${path}: the listed commits do not add up`);
  }
  return { status, aheadBy, later };
}

/** Why a later main commit stops this one (null when none does). `onMain` is relate(sha, 'main'). */
async function laterRelease(api, sha, onMain) {
  if (onMain.status === 'identical') return null;
  if (onMain.later === null) return `main is ${commits(onMain.aheadBy)} past \`${short(sha)}\` (more than ${MAX_NEWER_COMMITS}); a later commit is deployed instead`;
  for (const later of [...onMain.later].reverse()) {
    const run = await findPublished(api, later);
    if (run) return `the later main commit \`${later}\` already has published images (publish run ${run.id}); its deploy replaces this one`;
  }
  return null;
}

/** Requires the commit to be on main; returns relate(sha, 'main'). */
async function requireOnMain(api, sha) {
  const onMain = await relate(api, sha, BASE_BRANCH);
  if (!['identical', 'ahead'].includes(onMain.status)) fail(`\`${sha}\` is not on main (GitHub compares it to main as ${onMain.status}); nothing is deployed`);
  return onMain;
}

/** Turns a "never backwards" reason into the outcome for this kind of run. */
function settle(reason, { manual, dryRun }, notes) {
  if (!reason) return true;
  if (dryRun) {
    notes.push(`Dry run: a real run would deploy nothing here, because ${reason}.`);
    return true;
  }
  if (manual) fail(`Refused: ${reason}. Staging never moves backwards; to go back on purpose, follow the rollback runbook`);
  notes.push(`Skipped: ${reason}. Nothing was deployed; staging does not move backwards.`);
  return false;
}

/**
 * The gate job's decision. Returns { deploy, sha, runId, notes }; deploy false is a skip (nothing to deploy,
 * or a later commit replaces this one). Throws StagingError for a refusal and ApiError when GitHub could not answer.
 */
export async function resolveRelease(api, { publishRunId, sourceSha, dryRun = false }) {
  const manual = !publishRunId;
  const release = await findRelease(api, { publishRunId, sourceSha });
  if (!release.found) return { deploy: false, notes: [release.reason] };
  const { sha, run } = release;
  if (!(await ciPassed(api, sha))) fail(`No successful CI run on main exists for \`${sha}\`; nothing is deployed`);
  const onMain = await requireOnMain(api, sha);
  const notes = [];
  if (run.head_sha !== sha) {
    const label = await relate(api, sha, run.head_sha);
    if (label.status !== 'ahead') {
      fail(`Publish run ${run.id} ran for \`${run.head_sha}\`, which does not contain \`${sha}\` (GitHub compares them as ${label.status}); nothing is deployed`);
    }
    notes.push(`Publish run ${run.id} is labelled \`${short(run.head_sha)}\`, the head of main when it started. It built \`${short(sha)}\`, ${commits(label.aheadBy)} earlier, the commit its CI run passed for. That commit is deployed.`);
  }
  const deploy = settle(await laterRelease(api, sha, onMain), { manual, dryRun }, notes);
  return { deploy, sha, runId: String(run.id), notes };
}

/**
 * The version staging reports on GET /health/live, or { version: null, why } when it cannot be read (staging
 * down, an error page, no full SHA). The answer is not printed beyond its status code and version.
 */
export async function readServedVersion({ webBase, apiBase, fetchImpl = fetch, timeoutMs = HEALTH_TIMEOUT_MS }) {
  const raw = String(apiBase || webBase || '').replace(/\/+$/, '');
  let base;
  try {
    base = new URL(raw);
  } catch {
    fail('POII_WEB_BASE_URL (or POII_API_BASE_URL) is not a valid URL');
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname);
  if (base.protocol !== 'https:' && !(base.protocol === 'http:' && loopback)) fail('The staging health URL must use https');
  let response;
  try {
    response = await fetchImpl(`${raw}/health/live`, { headers: { accept: 'application/json' }, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    return { version: null, why: `the request failed (${error?.name ?? 'error'})` };
  }
  if (response.status !== 200) return { version: null, why: `HTTP ${response.status}` };
  let body;
  try {
    body = JSON.parse(await response.text());
  } catch {
    return { version: null, why: 'the answer is not JSON' };
  }
  const version = typeof body?.version === 'string' ? body.version : '';
  return SHA.test(version) ? { version } : { version: null, why: 'the answer names no full commit SHA' };
}

/**
 * The deploy job's check, inside the concurrency group and before Dokploy is touched. Returns { proceed, notes }.
 * `served` is readServedVersion's answer.
 */
export async function recheckRelease(api, { sha, manual, dryRun = false, served }) {
  if (!SHA.test(String(sha ?? ''))) fail('SOURCE_SHA must be a full 40-character lowercase hex SHA');
  const onMain = await requireOnMain(api, sha);
  const notes = [];
  let reason = await laterRelease(api, sha, onMain);
  if (!reason) {
    if (!served.version) {
      notes.push(`What staging serves could not be read (${served.why}); only the published releases were compared.`);
    } else if (served.version === sha) {
      notes.push(`Staging already serves \`${short(sha)}\`; it is deployed again.`);
    } else {
      const relation = await relate(api, sha, served.version);
      if (relation.status === 'ahead') {
        reason = `staging already serves \`${served.version}\`, a later commit`;
      } else if (relation.status === 'behind') {
        notes.push(`Staging serves \`${short(served.version)}\`, an earlier commit; \`${short(sha)}\` moves it forward.`);
      } else {
        const message = `staging serves \`${served.version}\`, which is neither an earlier nor a later commit than \`${sha}\` (GitHub compares them as ${relation.status})`;
        if (!dryRun) fail(`Refused: ${message}. Look at staging before deploying anything`);
        notes.push(`Dry run: a real run would stop here, because ${message}.`);
      }
    }
  }
  const proceed = settle(reason, { manual, dryRun }, notes);
  if (proceed && notes.length === 0) notes.push(`Nothing has moved past \`${short(sha)}\`; deploying it.`);
  return { proceed, notes };
}

// ---- command line -------------------------------------------------------------------------------

/** Job-output values are one line of printable text: newlines would inject further outputs. */
function setOutput(name, value) {
  if (!/^[a-z_]{1,64}$/.test(name)) throw new Error(`Internal error: output name ${name}`);
  const line = String(value ?? '').replace(/[\r\n]+/g, ' ').replace(/[^\x20-\x7e]/g, '?').slice(0, 1000);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${line}\n`);
}

function summary(markdown) {
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
}

function say(message) {
  console.log(message);
  summary(message);
}

function apiFromEnv(env) {
  return createApi({
    baseUrl: env.GITHUB_API_URL || 'https://api.github.com',
    token: env.GITHUB_TOKEN,
    repo: env.GITHUB_REPOSITORY,
    retryDelayMs: env.STAGING_RETRY_DELAY_MS ? Number(env.STAGING_RETRY_DELAY_MS) : 2000,
  });
}

function runKind(env) {
  if (!['workflow_run', 'workflow_dispatch'].includes(env.EVENT_NAME)) fail('EVENT_NAME must be workflow_run or workflow_dispatch');
  return { manual: env.EVENT_NAME === 'workflow_dispatch', dryRun: env.DRY_RUN === 'true' };
}

async function commandResolve(env) {
  const { manual, dryRun } = runKind(env);
  if (manual ? (!env.SOURCE_SHA || env.PUBLISH_RUN_ID) : (!env.PUBLISH_RUN_ID || env.SOURCE_SHA)) {
    fail('Give PUBLISH_RUN_ID after a publish run, or SOURCE_SHA for a manual dispatch (exactly one)');
  }
  if (dryRun && !manual) fail('DRY_RUN is only accepted on a manual dispatch');
  const api = apiFromEnv(env);
  const result = await resolveRelease(api, { publishRunId: manual ? undefined : env.PUBLISH_RUN_ID, sourceSha: manual ? env.SOURCE_SHA : undefined, dryRun });
  for (const note of result.notes) say(note);
  if (!result.deploy) {
    setOutput('enabled', 'false');
    return;
  }
  say(`Source \`${result.sha}\` from publish run [${result.runId}](https://github.com/${api.repo}/actions/runs/${result.runId}).`);
  setOutput('enabled', 'true');
  setOutput('source_sha', result.sha);
  setOutput('publish_run_id', result.runId);
}

async function commandRecheck(env) {
  const { manual, dryRun } = runKind(env);
  const api = apiFromEnv(env);
  const served = await readServedVersion({ webBase: env.POII_WEB_BASE_URL, apiBase: env.POII_API_BASE_URL });
  console.log(`Staging reports version: ${served.version ?? `unknown (${served.why})`}`);
  const result = await recheckRelease(api, { sha: env.SOURCE_SHA, manual, dryRun, served });
  for (const note of result.notes) say(note);
  setOutput('proceed', result.proceed ? 'true' : 'false');
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  switch (argv[0]) {
    case 'resolve': return commandResolve(env);
    case 'recheck': return commandRecheck(env);
    default: fail('usage: staging-release.mjs resolve|recheck');
  }
}

const invokedDirectly = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  main().catch(error => {
    if (error instanceof StagingError || error instanceof PromotionError) {
      console.error(`::error::${error.message}`);
      summary(`**Stopped:** ${error.message}\n`);
    } else if (error instanceof ApiError) {
      const message = `GitHub could not be asked (${error.message}). Nothing was deployed; run again later.`;
      console.error(`::error::${message}`);
      summary(`**Stopped:** ${message}\n`);
    } else {
      console.error(`::error::Unexpected failure: ${error?.name ?? 'Error'}: ${error?.message ?? ''}`);
    }
    process.exitCode = 1;
  });
}
