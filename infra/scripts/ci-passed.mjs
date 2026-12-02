#!/usr/bin/env node
// Did CI pass on main for exactly this commit? Node 24, no dependencies.
// Used by .github/workflows/publish.yml (a manual start publishes only such a commit) and by
// staging-release.mjs (the staging gate deploys only such a commit).
//
// Why it reads the Checks API: GitHub's filtered workflow-run list (`/actions/workflows/ci.yml/runs?head_sha=…`)
// lags behind and can miss a finished run for many minutes. On 2026-12-02 main-ci-catchup.sh saw CI run
// 46920280116 for `fce95dd` succeed and dispatched publish.yml 11 seconds later; publish.yml asked that list
// and got no hit, 18 seconds after the run had finished, and failed. The same day a classify run of #158 was
// still missing from that list 25 minutes after it ran, while the commit's check runs
// (`/commits/<sha>/check-runs`, what the merge gate reads) listed it. So the check runs are read here, then each
// run found there by its id, which is not a search either; and a missing run is looked for again a few times.
//
// Command line: `node infra/scripts/ci-passed.mjs`
//   GITHUB_TOKEN        required; read-only use (GET requests only); never printed
//   GITHUB_REPOSITORY   required; owner/name
//   GITHUB_API_URL      optional; default https://api.github.com (https only, except loopback for tests)
//   SOURCE_SHA          required; the commit, 40 lowercase hex characters
//   CI_LOOKS            optional; how often to look (default 6) …
//   CI_LOOK_DELAY_MS    optional; … and how long to wait between looks (default 10000): a run that has only
//                       just finished may need a moment to show
// Exit 0 when a passed run exists; 1 otherwise. Prints SHAs and run ids only.

import { appendFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { ApiError, PromotionError, createApi } from './promotion-class.mjs';

export const CI_WORKFLOW_PATH = '.github/workflows/ci.yml';
const BASE_BRANCH = 'main';
/** The runs publish.yml builds from: a push to main, or a dispatch on main (main-ci-catchup.sh). */
const CI_EVENTS = ['push', 'workflow_dispatch'];
/** CI's job that every CI run has; its check runs are looked at first. Any job of the run would do. */
const CI_FIRST_CHECK = 'verify';
/** Check suites looked at per commit, at most. A main commit has a handful (CI, CodeQL, publish, deploys). */
const MAX_SUITES = 30;
const SHA = /^[0-9a-f]{40}$/;

const sameRepo = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();

/** A run that counts: ci.yml, on main, for exactly `sha`, from a push or a dispatch in this repository, passed. */
export function passedCiRun(run, sha, repo) {
  return run?.path === CI_WORKFLOW_PATH && run.head_sha === sha && run.head_branch === BASE_BRANCH &&
    CI_EVENTS.includes(run.event) && run.status === 'completed' && run.conclusion === 'success' &&
    sameRepo(run.head_repository?.full_name, repo) && (run.repository === undefined || sameRepo(run.repository?.full_name, repo));
}

/**
 * The id of a passed CI run on main for exactly `sha`, or null. Throws ApiError when GitHub cannot be asked
 * or answers in an unexpected shape: that must never read as "no run".
 * @param {{ get: Function, repo: string }} api
 * @param {string} sha
 */
export async function ciPassed(api, sha) {
  if (!SHA.test(String(sha ?? ''))) throw new PromotionError('The commit must be a full 40-character lowercase hex SHA');
  const path = `/commits/${sha}/check-runs`;
  const suites = new Map();
  for (let page = 1; page <= 3; page += 1) {
    const data = await api.get(path, { filter: 'latest', per_page: 100, page });
    if (!Array.isArray(data?.check_runs)) throw new ApiError(`GitHub API ${path}: unexpected shape`);
    for (const check of data.check_runs) {
      // Jobs of GitHub Actions only: a check run's id is then its job's id.
      if (check?.app?.slug !== 'github-actions' || check.head_sha !== sha || !Number.isSafeInteger(check.id)) continue;
      const suite = check.check_suite?.id ?? `check-${check.id}`;
      if (!suites.has(suite) || check.name === CI_FIRST_CHECK) suites.set(suite, check);
    }
    if (data.check_runs.length < 100) break;
  }
  const order = [...suites.values()].sort((a, b) => Number(b.name === CI_FIRST_CHECK) - Number(a.name === CI_FIRST_CHECK));
  const seen = new Set();
  for (const check of order.slice(0, MAX_SUITES)) {
    const job = await api.get(`/actions/jobs/${check.id}`);
    if (!Number.isSafeInteger(job?.run_id)) throw new ApiError(`GitHub API /actions/jobs/${check.id}: unexpected shape`);
    if (seen.has(job.run_id)) continue;
    seen.add(job.run_id);
    const run = await api.get(`/actions/runs/${job.run_id}`);
    if (passedCiRun(run, sha, api.repo)) return run.id;
  }
  return null;
}

/** Looks up to `looks` times, `delayMs` apart, for a passed CI run. Returns its id, or null. */
export async function waitForCiPass(api, sha, { looks = 6, delayMs = 10_000, wait = sleep } = {}) {
  for (let look = 1; look <= looks; look += 1) {
    if (look > 1) await wait(delayMs);
    const id = await ciPassed(api, sha);
    if (id !== null) return id;
  }
  return null;
}

// ---- command line -------------------------------------------------------------------------------

function summary(markdown) {
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
}

function count(value, fallback, name) {
  if (value === undefined || value === '') return fallback;
  if (!/^[0-9]{1,6}$/.test(value)) throw new PromotionError(`${name} must be a whole number`);
  return Number(value);
}

export async function main(env = process.env) {
  const sha = env.SOURCE_SHA;
  if (!SHA.test(String(sha ?? ''))) throw new PromotionError('SOURCE_SHA must be a full 40-character lowercase hex SHA');
  const looks = Math.max(1, count(env.CI_LOOKS, 6, 'CI_LOOKS'));
  const delayMs = count(env.CI_LOOK_DELAY_MS, 10_000, 'CI_LOOK_DELAY_MS');
  const api = createApi({ baseUrl: env.GITHUB_API_URL || 'https://api.github.com', token: env.GITHUB_TOKEN, repo: env.GITHUB_REPOSITORY, retryDelayMs: Math.min(delayMs, 2000) });
  const id = await waitForCiPass(api, sha, { looks, delayMs });
  if (id === null) {
    throw new PromotionError(`No successful CI run on main for \`${sha}\` (looked ${looks} times, ${Math.round(((looks - 1) * delayMs) / 1000)} s apart in all). Nothing is published`);
  }
  const line = `CI passed on main for \`${sha}\`: run [${id}](https://github.com/${api.repo}/actions/runs/${id}).`;
  console.log(line);
  summary(line);
  return id;
}

const invokedDirectly = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  main().catch(error => {
    if (error instanceof PromotionError) {
      console.error(`::error::${error.message}.`);
      summary(`**Stopped:** ${error.message}.\n`);
    } else if (error instanceof ApiError) {
      const message = `GitHub could not be asked (${error.message}). Nothing is published; run again later.`;
      console.error(`::error::${message}`);
      summary(`**Stopped:** ${message}\n`);
    } else {
      console.error(`::error::Unexpected failure: ${error?.name ?? 'Error'}: ${error?.message ?? ''}`);
    }
    process.exitCode = 1;
  });
}
