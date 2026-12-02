// Tests for cloudflare-ranges.mjs. No network: `refresh` gets a stand-in fetch, and the checked-in list is read from disk.
// Run: node --test "infra/scripts/*.test.mjs"
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { changes, MODULE_PATH, parseRanges, readModule, refresh, renderModule, SOURCES } from './cloudflare-ranges.mjs';

const SCRIPT = fileURLToPath(new URL('./cloudflare-ranges.mjs', import.meta.url));
// The shape Cloudflare publishes: one range per line, no trailing newline on the last one.
const V4 = '173.245.48.0/20\n103.21.244.0/22\n104.16.0.0/13';
const V6 = '2400:cb00::/32\n2606:4700::/32\n2a06:98c0::/29';

test('parses the published lists in order, with or without a final newline or CR', () => {
  assert.deepEqual(parseRanges(V4, 'ipv4'), ['173.245.48.0/20', '103.21.244.0/22', '104.16.0.0/13']);
  assert.deepEqual(parseRanges(`${V4.replace(/\n/g, '\r\n')}\r\n`, 'ipv4'), parseRanges(V4, 'ipv4'));
  assert.deepEqual(parseRanges('2400:CB00::/32\n', 'ipv6'), ['2400:cb00::/32'], 'IPv6 in lower case');
});

test('refuses anything that is not a plain list of narrow network ranges of the right family', () => {
  const refused = [
    ['', 'ipv4', /empty/],
    ['<!doctype html><title>Just a moment...</title>', 'ipv4', /not an ipv4 range/],
    ['173.245.48.0', 'ipv4', /not an ipv4 range/],
    ['173.245.48.0/33', 'ipv4', /prefix/],
    ['0.0.0.0/0', 'ipv4', /prefix \/0/],
    ['10.0.0.0/7', 'ipv4', /prefix \/7/],
    ['173.245.48.1/20', 'ipv4', /host bits/],
    ['173.245.48.0/20\n173.245.48.0/20', 'ipv4', /listed twice/],
    ['2400:cb00::/32', 'ipv4', /not an ipv4 range/],
    ['173.245.48.0/20', 'ipv6', /not an ipv6 range/],
    ['::ffff:1.2.3.0/120', 'ipv6', /not an ipv6 range/],
    ['::/0', 'ipv6', /prefix \/0/],
    ['2400:cb00::1/32', 'ipv6', /host bits/],
    ['2a06:98c4::/29', 'ipv6', /host bits/],
    [Array.from({ length: 201 }, (_, i) => `10.${i}.0.0/16`).join('\n'), 'ipv4', /at most 200/],
  ];
  for (const [text, family, message] of refused) assert.throws(() => parseRanges(text, family), message, `${family}: ${text.slice(0, 40)}`);
  assert.throws(() => parseRanges(V4, 'ipv5'), /unknown family/);
});

test('the module is rendered byte for byte and read back; a hand edit is refused', () => {
  const lists = { ipv4: parseRanges(V4, 'ipv4'), ipv6: parseRanges(V6, 'ipv6'), readOn: '2026-12-02' };
  const text = renderModule(lists);
  assert.match(text, /^\/\/ Cloudflare's published address ranges \(https:\/\/www\.cloudflare\.com\/ips-v4 and/);
  assert.match(text, /export const CLOUDFLARE_IPV4_RANGES: readonly string\[\] = \[\n {2}'173\.245\.48\.0\/20',\n/);
  assert.deepEqual(readModule(text), lists);
  assert.throws(() => readModule(text.replace("'104.16.0.0/13',", "'104.16.0.0/13', // extra")), /generated form/);
  assert.throws(() => readModule(text.replace("'104.16.0.0/13'", "'104.16.0.0/1'")), /prefix/);
  assert.throws(() => renderModule({ ...lists, readOn: 'today' }), /YYYY-MM-DD/);
});

test('the checked-in list is well-formed, in generated form, and holds both families', async () => {
  const { ipv4, ipv6, readOn } = readModule(readFileSync(MODULE_PATH, 'utf8'));
  assert.ok(ipv4.length >= 10 && ipv6.length >= 5, `${ipv4.length} IPv4, ${ipv6.length} IPv6`);
  assert.match(readOn, /^\d{4}-\d{2}-\d{2}$/);
  const result = await new Promise(resolve => execFile(process.execPath, [SCRIPT, 'check'], (error, stdout, stderr) => resolve({ error, stdout, stderr })));
  assert.equal(result.error, null, result.stderr);
  assert.match(result.stdout, /in generated form/);
});

test('refresh reads both lists without credentials or redirects, writes the module and reports what changed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'poii-cf-ranges-'));
  try {
    const out = join(dir, 'ranges.ts');
    const asked = [];
    const fetch = async (url, init) => {
      asked.push({ url, redirect: init.redirect, headers: init.headers });
      return new Response(url === SOURCES.ipv4 ? `${V4}\n198.41.128.0/17` : V6);
    };
    const previous = { ipv4: parseRanges(`${V4}\n131.0.72.0/22`, 'ipv4'), ipv6: parseRanges(V6, 'ipv6') };
    const result = await refresh({ fetch, out, today: new Date('2027-01-15T08:00:00Z'), previous });
    assert.deepEqual(asked.map(a => a.url), [SOURCES.ipv4, SOURCES.ipv6]);
    for (const a of asked) {
      assert.equal(a.redirect, 'error');
      assert.deepEqual(Object.keys(a.headers), ['accept'], 'no credentials, no cookies');
    }
    assert.deepEqual(result, { readOn: '2027-01-15', ipv4: { added: ['198.41.128.0/17'], removed: ['131.0.72.0/22'] }, ipv6: { added: [], removed: [] } });
    assert.deepEqual(readModule(readFileSync(out, 'utf8')).ipv4.at(-1), '198.41.128.0/17');

    const broken = async url => new Response(url === SOURCES.ipv4 ? V4 : '<html>error</html>');
    await assert.rejects(refresh({ fetch: broken, out, previous }), /not an ipv6 range/);
    assert.equal(readModule(readFileSync(out, 'utf8')).readOn, '2027-01-15', 'a failed refresh leaves the file as it was');
    const down = async () => new Response('busy', { status: 503 });
    await assert.rejects(refresh({ fetch: down, out }), /answered 503/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('changes lists additions and removals', () => {
  assert.deepEqual(changes(['a', 'b'], ['b', 'c']), { added: ['c'], removed: ['a'] });
});
