// Tests for image-provenance.sh and its use in the workflows. `gh` and `docker` are MOCKED by stand-ins on PATH;
// nothing talks to GitHub or a registry, and no signature is checked here. jq is the real one.
// Run: node --test "infra/scripts/*.test.mjs"
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./image-provenance.sh', import.meta.url));
const workflow = name => readFileSync(new URL(`../../.github/workflows/${name}`, import.meta.url), 'utf8');
const API = `ghcr.io/wb-devworld/poii-api@sha256:${'a'.repeat(64)}`;
const WEB = `ghcr.io/wb-devworld/poii-web@sha256:${'b'.repeat(64)}`;
const sbom = count => ({ SPDX: { packages: Array.from({ length: count }, (_, i) => ({ name: `p${i}` })) } });

let dir;
before(() => {
  dir = mkdtempSync(join(tmpdir(), 'poii-provenance-test-'));
  writeFileSync(join(dir, 'gh'), '#!/usr/bin/env bash\necho "gh $*" >> "$CALLS"\n[[ "$*" == *"${FAKE_UNSIGNED:-nothing-unsigned}"* ]] && { echo "no attestations found"; exit 1; }\nexit 0\n', { mode: 0o755 });
  writeFileSync(join(dir, 'docker'), '#!/usr/bin/env bash\necho "docker $*" >> "$CALLS"\ncase "$1" in\n  login) cat > /dev/null; exit "${FAKE_LOGIN:-0}" ;;\n  buildx) printf "%s\\n" "$FAKE_SBOM" ;;\nesac\n', { mode: 0o755 });
});
beforeEach(() => { for (const f of ['calls', 'summary']) rmSync(join(dir, f), { force: true }); });
after(() => rmSync(dir, { recursive: true, force: true }));

const read = name => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8') : '');
function run(env = {}, refs = [API, WEB]) {
  const result = spawnSync('bash', [SCRIPT, ...refs], {
    encoding: 'utf8',
    env: {
      PATH: dir + delimiter + process.env.PATH, HOME: dir, CALLS: join(dir, 'calls'), GITHUB_STEP_SUMMARY: join(dir, 'summary'),
      GITHUB_REPOSITORY: 'example/poii', ACTOR: 'someone', GH_TOKEN: 'MUST-NOT-BE-PRINTED', PROVENANCE_NO_SLEEP: '1',
      FAKE_SBOM: JSON.stringify(sbom(3)), ...env,
    },
  });
  const all = { code: result.status, output: result.stdout + result.stderr, calls: read('calls'), summary: read('summary') };
  assert.doesNotMatch(all.output + all.calls + all.summary, /MUST-NOT-BE-PRINTED/);
  return all;
}

describe('image-provenance.sh (gh and docker mocked)', () => {
  test('signed images with a parts list pass, and the signer must be publish.yml on main', () => {
    const result = run({ REQUIRE: 'true' });
    assert.equal(result.code, 0, result.output);
    assert.doesNotMatch(result.summary, /Not verified/);
    for (const ref of [API, WEB]) {
      assert.ok(result.calls.includes(`gh attestation verify oci://${ref} --repo example/poii --deny-self-hosted-runners --cert-identity https://github.com/example/poii/.github/workflows/publish.yml@refs/heads/main`));
    }
    assert.match(result.summary, /api image: parts list with 3 packages/);
    assert.match(result.calls, /docker logout ghcr\.io/);
  });

  test('reads the parts list of an index with several platforms too', () => {
    assert.match(run({ FAKE_SBOM: JSON.stringify({ 'linux/amd64': sbom(2), 'linux/arm64': sbom(2) }) }).summary, /web image: parts list with 4 packages/);
  });

  for (const [what, env, refs, message] of [
    ['an unsigned image', { FAKE_UNSIGNED: 'poii-web' }, undefined, /web image: no valid signed build provenance/],
    ['no parts list', { FAKE_SBOM: 'null' }, undefined, /api image: no parts list/],
    ['an empty parts list', { FAKE_SBOM: JSON.stringify(sbom(0)) }, undefined, /api image: no parts list/],
    ['an answer that is not JSON', { FAKE_SBOM: 'ERROR: not found' }, undefined, /api image: no parts list/],
    ['a refused GHCR sign-in', { FAKE_LOGIN: '1' }, undefined, /sign-in to GHCR failed/],
    ['a reference without a digest', {}, [API, 'ghcr.io/wb-devworld/poii-web:latest'], /web image: the reference is missing or malformed/],
  ]) {
    test(`${what}: a warning while report-only, a stop only when REQUIRE is exactly true`, () => {
      for (const value of ['', 'false', 'TRUE']) {
        const report = run({ ...env, REQUIRE: value }, refs);
        assert.equal(report.code, 0, report.output);
        assert.match(report.output, /::warning::/);
        assert.doesNotMatch(report.output, /::error::/);
      }
      const required = run({ ...env, REQUIRE: 'true' }, refs);
      assert.equal(required.code, 1);
      assert.match(required.output, /::error::/);
      assert.match(required.summary, message);
    });
  }
});

describe('the workflows', () => {
  const SWITCH = "continue-on-error: ${{ vars.POII_REQUIRE_IMAGE_PROVENANCE != 'true' }}";

  test('publish.yml puts a parts list in both pushed images, by a scanner pinned by digest', () => {
    const yml = workflow('publish.yml');
    assert.equal(yml.match(/push: true\n\s+sbom: \$\{\{ env\.SBOM \}\}/g)?.length, 2);
    assert.match(yml, /SBOM: generator=\S+:\d+\.\d+\.\d+@sha256:[0-9a-f]{64}\n/);
  });

  test('only the sign job of publish.yml may sign; it runs after the images job and never pushes to GHCR', () => {
    const yml = workflow('publish.yml');
    const sign = yml.slice(yml.indexOf('\n  sign:'));
    assert.ok(yml.indexOf('\n  sign:') > 0);
    assert.doesNotMatch(yml.slice(0, yml.indexOf('\n  sign:')), /id-token:|attestations:/);
    assert.match(sign, /needs: images\n/);
    assert.match(sign, /permissions:\n\s+id-token: write\n\s+attestations: write\n\s+strategy:/);
    assert.match(sign, /uses: actions\/attest@[0-9a-f]{40} # v\d+\.\d+\.\d+/);
    assert.doesNotMatch(sign, /push-to-registry: true|sbom-path/);
    assert.ok(sign.includes(SWITCH));
  });

  for (const name of ['deploy-staging.yml', 'deploy-production.yml']) {
    test(`${name} checks the verified digests before Dokploy is touched, report-only by default`, () => {
      const steps = workflow(name).split('\n      - ');
      const index = steps.findIndex(step => step.includes('infra/scripts/image-provenance.sh "$API_IMAGE" "$WEB_IMAGE"'));
      assert.ok(index > steps.findIndex(step => step.includes('id: images')));
      assert.ok(index < steps.findIndex(step => step.includes('dokploy-deploy.mjs')));
      assert.ok(steps[index].includes(SWITCH));
      assert.match(steps[index], /if: steps\.fresh\.outputs\.proceed == 'true'/);
      assert.match(steps[index], /REQUIRE: \$\{\{ vars\.POII_REQUIRE_IMAGE_PROVENANCE \}\}/);
      assert.match(steps[index], /API_IMAGE: \$\{\{ steps\.images\.outputs\.api_image \}\}/);
      assert.match(workflow(name), /attestations: read/);
    });
  }
});
