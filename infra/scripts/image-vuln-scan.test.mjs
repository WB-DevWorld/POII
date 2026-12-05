// Tests for image-vuln-scan.mjs: the exception rules, the decision on Trivy's report, the pinned scanner, and
// that both workflows run the scan on both images (CI on its build, publish.yml before it pushes). No Docker and
// no network: the scan itself runs in ci.yml on every pull request, on the images CI builds.
// Run: node --test "infra/scripts/*.test.mjs"
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  classify, countsLine, covers, dayOf, EXCEPTIONS_FILE, findingLine, markdownSummary, MAX_EXCEPTION_DAYS, parseExceptions, ScanError,
  TRIVY_IMAGE, TRIVY_VERSION,
} from './image-vuln-scan.mjs';

const REPO = fileURLToPath(new URL('../../', import.meta.url));
const workflow = name => readFileSync(`${REPO}.github/workflows/${name}`, 'utf8');
const DAY = '2026-12-04';
const REASON = 'No fixed version for Alpine 3.25 yet; the affected daemon is never started in POII.';

const exceptions = entries => JSON.stringify({ description: 'test', exceptions: entries });

/** A Trivy report (schema 2) with an Alpine result and a Node result. */
function report({ os = [], node = [] } = {}) {
  return {
    SchemaVersion: 2,
    ArtifactName: '/tmp/image.tar',
    ArtifactType: 'container_image',
    Metadata: { OS: { Family: 'alpine', Name: '3.25.0' } },
    Results: [
      { Target: '/tmp/image.tar (alpine 3.25.0)', Class: 'os-pkgs', Type: 'alpine', Vulnerabilities: os },
      { Target: 'Node.js', Class: 'lang-pkgs', Type: 'node-pkg', Vulnerabilities: node },
    ],
  };
}

const vuln = (id, severity, pkg, installed, fixed, extra = {}) => ({
  VulnerabilityID: id, Severity: severity, PkgName: pkg, InstalledVersion: installed, FixedVersion: fixed, Title: `${pkg}: something`, ...extra,
});

describe('the scanner', () => {
  test('is Trivy, pinned by version and by digest', () => {
    const match = /^public\.ecr\.aws\/aquasecurity\/trivy:(\d+\.\d+\.\d+)@sha256:[0-9a-f]{64}$/.exec(TRIVY_IMAGE);
    assert.ok(match, TRIVY_IMAGE);
    assert.equal(match[1], TRIVY_VERSION);
    // The releases tampered with in March 2026 (GHSA-69fq-xp46-6x23).
    assert.ok(!['0.69.4', '0.69.5', '0.69.6'].includes(TRIVY_VERSION));
  });
});

describe('exceptions', () => {
  test('the file in the repository is valid today', () => {
    const { active, expired } = parseExceptions(readFileSync(EXCEPTIONS_FILE, 'utf8'), dayOf());
    assert.equal(expired.length, 0, 'an expired exception covers nothing: remove it');
    for (const entry of active) assert.ok(entry.reason.length >= 20);
  });

  test('an entry needs an id, a reason and an expiry date; a package is optional', () => {
    const good = { id: 'CVE-2026-140044', reason: REASON, expires: '2027-01-15' };
    assert.deepEqual(parseExceptions(exceptions([good]), DAY).active, [good]);
    const narrowed = { ...good, id: 'GHSA-w3gc-668g-rf8f', package: 'cross-spawn' };
    assert.deepEqual(parseExceptions(exceptions([narrowed]), DAY).active, [narrowed]);
    const refused = [
      [{ reason: REASON, expires: '2027-01-15' }, /"id" must be a CVE or GHSA id/],
      [{ ...good, id: 'cve-2026-1' }, /"id"/],
      [{ ...good, id: 'NSWG-ECO-1' }, /"id"/],
      [{ id: good.id, expires: '2027-01-15' }, /"reason"/],
      [{ ...good, reason: 'accepted' }, /"reason"/],
      [{ ...good, reason: '                         ' }, /"reason"/],
      [{ id: good.id, reason: REASON }, /"expires"/],
      [{ ...good, expires: '2027-02-30' }, /"expires" must be a date/],
      [{ ...good, expires: '15.01.2027' }, /"expires" must be a date/],
      [{ ...good, expires: '2099-12-31' }, new RegExp(`more than ${MAX_EXCEPTION_DAYS} days ahead`)],
      [{ ...good, package: '' }, /"package"/],
      [{ ...good, severity: 'LOW' }, /unknown field "severity"/],
      ['CVE-2026-140044', /not an object/],
    ];
    for (const [entry, message] of refused) {
      assert.throws(() => parseExceptions(exceptions([entry]), DAY), error => error instanceof ScanError && message.test(error.message), JSON.stringify(entry));
    }
  });

  test('the file itself must be an object with an exceptions list and nothing else', () => {
    for (const text of ['', '[]', '{}', '{"exceptions": {}}', '{"exceptions": [], "ignore": []}', 'exceptions: []']) {
      assert.throws(() => parseExceptions(text, DAY), ScanError, text);
    }
  });

  test('an entry counts through its expiry date and is expired the day after', () => {
    const entry = { id: 'CVE-2026-140044', reason: REASON, expires: DAY };
    assert.deepEqual(parseExceptions(exceptions([entry]), DAY), { active: [entry], expired: [] });
    assert.deepEqual(parseExceptions(exceptions([entry]), '2026-12-05'), { active: [], expired: [entry] });
  });

  test('at most 90 days ahead, counted from the day of the run', () => {
    const entry = expires => ({ id: 'CVE-2026-140044', reason: REASON, expires });
    assert.equal(parseExceptions(exceptions([entry('2027-03-04')]), DAY).active.length, 1);
    assert.throws(() => parseExceptions(exceptions([entry('2027-03-05')]), DAY), /latest 2027-03-04/);
  });

  test('the same id and package twice is refused', () => {
    const entry = { id: 'CVE-2026-140044', reason: REASON, expires: '2027-01-15' };
    assert.throws(() => parseExceptions(exceptions([entry, { ...entry }]), DAY), /listed twice/);
    assert.equal(parseExceptions(exceptions([entry, { ...entry, package: 'busybox' }]), DAY).active.length, 2);
  });

  test('an exception covers a finding by its id or another id of it, and only its package when one is named', () => {
    const finding = vuln('CVE-2026-1', 'HIGH', 'tar', '7.5.22', '8.0.0', { VendorIDs: ['GHSA-aaaa-bbbb-cccc'] });
    assert.ok(covers({ id: 'CVE-2026-1' }, finding));
    assert.ok(covers({ id: 'GHSA-aaaa-bbbb-cccc' }, finding));
    assert.ok(covers({ id: 'CVE-2026-1', package: 'tar' }, finding));
    assert.ok(!covers({ id: 'CVE-2026-1', package: 'minizlib' }, finding));
    assert.ok(!covers({ id: 'CVE-2026-2' }, finding));
  });
});

describe('the decision on a report', () => {
  test('HIGH or CRITICAL with a fixed version fails; without one it is listed; lower severities are only counted', () => {
    const scan = classify(report({
      os: [
        vuln('CVE-2026-10', 'CRITICAL', 'libssl3', '3.5.9-r0', '3.5.10-r0'),
        vuln('CVE-2026-11', 'HIGH', 'busybox', '1.38.0-r9', ''),
        vuln('CVE-2026-12', 'MEDIUM', 'zlib', '1.4-r0', '1.4-r1'),
        vuln('CVE-2026-13', 'LOW', 'zlib', '1.4-r0', ''),
      ],
      node: [vuln('CVE-2026-14', 'HIGH', 'tar', '7.5.22', '8.0.0', { PkgPath: 'app/node_modules/tar/package.json' })],
    }), []);
    assert.equal(scan.os, 'alpine 3.25.0');
    assert.deepEqual(scan.counts, {
      CRITICAL: { all: 1, fixable: 1 }, HIGH: { all: 2, fixable: 1 }, MEDIUM: { all: 1, fixable: 1 }, LOW: { all: 1, fixable: 0 }, UNKNOWN: { all: 0, fixable: 0 },
    });
    assert.deepEqual(scan.findings.map(f => [f.kind, f.severity, f.id, [...f.places]]), [
      ['FAIL', 'CRITICAL', 'CVE-2026-10', ['alpine 3.25.0']],
      ['FAIL', 'HIGH', 'CVE-2026-14', ['app/node_modules/tar']],
      ['UNFIXED', 'HIGH', 'CVE-2026-11', ['alpine 3.25.0']],
    ]);
    assert.match(findingLine(scan.findings[0]), /^FAIL {5}CRITICAL CVE-2026-10 +libssl3 3\.5\.9-r0 \(alpine 3\.25\.0\): fixed in 3\.5\.10-r0$/);
    assert.match(findingLine(scan.findings[2]), /no fixed version yet$/);
    assert.equal(countsLine('poii-api:ci', scan),
      'image-vuln-scan poii-api:ci (alpine 3.25.0): CRITICAL 1, HIGH 2, MEDIUM 1, LOW 1, UNKNOWN 0; with a fixed version: CRITICAL 1, HIGH 1');
  });

  test('an exception in force turns a failing finding into a known one, with its reason and expiry', () => {
    const exception = { id: 'CVE-2026-14', package: 'tar', reason: REASON, expires: '2027-01-15' };
    const scan = classify(report({ node: [vuln('CVE-2026-14', 'HIGH', 'tar', '7.5.22', '8.0.0', { PkgPath: 'app/node_modules/tar/package.json' })] }), [exception]);
    assert.deepEqual(scan.findings.map(f => f.kind), ['KNOWN']);
    assert.ok(scan.used.has(exception));
    assert.match(findingLine(scan.findings[0]), /accepted until 2027-01-15: No fixed version/);
    // The same id in another package is not covered.
    const other = classify(report({ node: [vuln('CVE-2026-14', 'HIGH', 'minizlib', '3.0.0', '3.0.1')] }), [exception]);
    assert.deepEqual(other.findings.map(f => f.kind), ['FAIL']);
    assert.equal(other.used.size, 0);
  });

  test('one line per package version, however many copies of it the image holds', () => {
    const copies = ['a', 'b', 'c'].map(dir => vuln('CVE-2026-20', 'HIGH', 'undici', '6.28.0', '6.29.1', { PkgPath: `${dir}/node_modules/undici/package.json` }));
    const scan = classify(report({ node: copies }), []);
    assert.equal(scan.counts.HIGH.all, 3);
    assert.equal(scan.findings.length, 1);
    assert.match(findingLine(scan.findings[0]), /\(a\/node_modules\/undici and 2 more\)/);
  });

  test('an unknown severity counts as UNKNOWN; a report without findings is clean; another shape is refused', () => {
    const scan = classify(report({ os: [vuln('CVE-2026-30', 'NEGLIGIBLE', 'musl', '1.2.5-r10', '')] }), []);
    assert.equal(scan.counts.UNKNOWN.all, 1);
    assert.deepEqual(scan.findings, []);
    assert.deepEqual(classify({ SchemaVersion: 2, Metadata: {} }, []).findings, []);
    for (const bad of [null, {}, { SchemaVersion: 1, Results: [] }, { SchemaVersion: 2, Results: {} }]) {
      assert.throws(() => classify(bad, []), ScanError, JSON.stringify(bad));
    }
  });

  test('the run summary has a row per image and lists every HIGH or CRITICAL finding', () => {
    const clean = classify(report(), []);
    const dirty = classify(report({ os: [vuln('CVE-2026-11', 'HIGH', 'busybox', '1.38.0-r9', '')] }), []);
    const text = markdownSummary({ UpdatedAt: '2026-12-04T19:09:31Z' }, [{ image: 'poii-api:ci', scan: clean }, { image: 'poii-web:ci', scan: dirty }]);
    assert.match(text, /Trivy 0\.\d+\.\d+, vulnerability database updated 2026-12-04T19:09:31Z/);
    assert.match(text, /\| `poii-api:ci` \| alpine 3\.25\.0 \| 0 \(0 with a fix\) \| 0 \(0 with a fix\) \| 0 \| 0 \| 0 \| 0 \| 0 \| 0 \|/);
    assert.match(text, /\| `poii-web:ci` \| alpine 3\.25\.0 \| 0 \(0 with a fix\) \| 1 \(0 with a fix\) \| 0 \| 0 \| 0 \| 0 \| 1 \| 0 \|/);
    assert.match(text, /poii-web:ci {2}UNFIXED {2}HIGH {5}CVE-2026-11/);
    assert.match(markdownSummary(null, [{ image: 'poii-api:ci', scan: clean }]), /No HIGH or CRITICAL finding in any image/);
    // A backslash is escaped before a pipe, so `a\|b` stays in its cell.
    assert.ok(markdownSummary(null, [{ image: 'a\\|b', scan: clean }]).includes('| `a\\\\\\|b` |'));
  });
});

describe('the workflows', () => {
  test('CI scans both images it builds, after building them', () => {
    const ci = workflow('ci.yml');
    const build = ci.indexOf('docker build -f apps/web/Dockerfile -t poii-web:ci .');
    const scan = ci.indexOf('node infra/scripts/image-vuln-scan.mjs poii-api:ci poii-web:ci');
    assert.ok(build > 0 && scan > build, 'ci.yml runs image-vuln-scan.mjs on poii-api:ci and poii-web:ci after the builds');
  });

  test('publish.yml scans both images before the first push and has Node for it on every start', () => {
    const publish = workflow('publish.yml');
    const scan = publish.indexOf('node infra/scripts/image-vuln-scan.mjs poii-api:candidate poii-web:candidate');
    const firstPush = publish.indexOf('push: true');
    assert.ok(scan > 0, 'publish.yml runs image-vuln-scan.mjs on both candidate images');
    assert.ok(firstPush > scan, 'the scan comes before any push');
    for (const [file, tag] of [['apps/api/Dockerfile', 'poii-api:candidate'], ['apps/web/Dockerfile', 'poii-web:candidate']]) {
      const step = new RegExp(`file: ${file.replace('/', '\\/')}\\n\\s+load: true\\n(?:\\s+.*\\n)*?\\s+tags: ${tag}`);
      assert.match(publish, step, `${file} is built into the runner's Docker as ${tag}`);
    }
    const setupNode = /- uses: actions\/setup-node@v\d+\n(\s+)(\S[^\n]*)/.exec(publish);
    assert.ok(setupNode, 'publish.yml sets up Node');
    assert.doesNotMatch(setupNode[2], /^if:/, 'Node is set up on every start, not only a manual one');
    assert.ok(publish.indexOf('actions/setup-node') < scan);
  });

  test('the dependency audit covers production and development dependencies, failing on high', () => {
    const ci = workflow('ci.yml');
    assert.match(ci, /pnpm audit --prod --audit-level high \|\| status=1/);
    assert.match(ci, /pnpm audit --audit-level high \|\| status=1/);
  });
});
