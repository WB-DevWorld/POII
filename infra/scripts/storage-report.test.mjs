// Runs the tests of storage_report.py (infra/scripts/storage_report_test.py) with the other script tests in CI.
// The part on a real Docker runs on CI, or with POII_STORAGE_DOCKER_TEST=1. Skipped on Windows: the tool runs on Linux
// servers only, and Python has no file locks (fcntl) there.
// Run: node --test infra/scripts/storage-report.test.mjs
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const TESTS = fileURLToPath(new URL('./storage_report_test.py', import.meta.url));
const SCRIPT = fileURLToPath(new URL('./storage_report.py', import.meta.url));
const EXAMPLE = fileURLToPath(new URL('./storage-policy.example.json', import.meta.url));
const python = ['python3', 'python'].find(cmd => spawnSync(cmd, ['--version'], { encoding: 'utf8' }).status === 0);
const skip = process.platform === 'win32' ? 'the tool runs on Linux servers only'
  : !python ? 'needs Python 3' : !existsSync('/etc/machine-id') ? 'needs /etc/machine-id' : false;

test('storage_report.py: the eight safety conditions', { skip, timeout: 240_000 }, () => {
  const run = spawnSync(python, ['-B', TESTS], { encoding: 'utf8' });
  console.log(run.stderr.trim());
  assert.equal(run.status, 0, run.stderr);
});

test('the example policy is accepted', { skip }, () => {
  const check = 'import json, sys; sys.path.insert(0, sys.argv[1]); import storage_report; storage_report.check_policy(json.load(open(sys.argv[2])))';
  const run = spawnSync(python, ['-B', '-c', check, fileURLToPath(new URL('.', import.meta.url)), EXAMPLE], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.ok(JSON.parse(readFileSync(EXAMPLE, 'utf8')).projects.every(project => project.keepReleases >= 2));
  assert.match(readFileSync(SCRIPT, 'utf8'), /It cannot delete anything/);
});
