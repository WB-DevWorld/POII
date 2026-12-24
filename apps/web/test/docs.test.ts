// The documentation stays true where a machine can tell (DOCUMENTATION_MAINTENANCE.md, "What is checked by a machine"):
// every relative link and heading link in a Markdown file resolves, every document can be reached from
// PROJECT_KNOWLEDGE_INDEX.md, and the lists of settings, tables and decision records have no gaps. It runs here because
// `pnpm test` runs on every pull request; it reads files only.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { test } from 'node:test';

const root = resolve(__dirname, '..', '..', '..');
const INDEX = 'PROJECT_KNOWLEDGE_INDEX.md';
const SKIP = new Set(['node_modules', '.git', '.next', 'dist', 'artifacts', 'playwright-report', 'test-results', '.poii-storage']);
// Made-up sources that tests read, and files a tool writes: not documentation.
const NOT_DOCUMENTS = [/^fixtures\/(?!README\.md$)/, /^apps\/web\/AGENTS\.md$/, /^\.github\//];

const read = (path: string) => readFileSync(join(root, path), 'utf8');
const slashes = (path: string) => path.split(sep).join('/');

function files(dir: string, accept: RegExp): string[] {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap(entry => {
    const path = dir ? `${dir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) return SKIP.has(entry.name) ? [] : files(path, accept);
    return accept.test(entry.name) ? [path] : [];
  });
}

/** The text without fenced code, where a link is an example; line count kept. */
const prose = (text: string) => text.replace(/^( *)(```|~~~)[\s\S]*?^\1\2\s*$/gm, block => block.replace(/[^\n]/g, ''));

/** What a heading shows: a link's text, the words of a code span as they are, and no HTML tag. Read once, left to right. */
function headingWords(heading: string): string {
  const pieces = heading.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').matchAll(/`([^`]*)`|<[^<>]*>|([^`<]+|[`<])/g);
  return [...pieces].map(([, code, words]) => code ?? words ?? '').join('');
}

/** GitHub's anchor for each heading (repeats get -1, -2, …) and every id written by hand. */
function anchors(text: string): Set<string> {
  const found = new Set<string>();
  const seen = new Map<string, number>();
  for (const [, heading] of prose(text).matchAll(/^#{1,6}\s+(.+?)\s*#*\s*$/gm)) {
    const slug = headingWords(heading!).toLowerCase().replace(/[^\p{L}\p{N}\p{M} _-]/gu, '').replace(/ /g, '-');
    const count = seen.get(slug) ?? 0;
    seen.set(slug, count + 1);
    found.add(count === 0 ? slug : `${slug}-${count}`);
  }
  for (const [, id] of text.matchAll(/<a id="([^"]+)">/g)) found.add(id!);
  return found;
}

/** Relative link targets of a document, code spans left out. */
function links(text: string): string[] {
  const plain = prose(text).replace(/`[^`\n]*`/g, '');
  return [...plain.matchAll(/\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)]
    .map(match => match[1]!)
    .filter(target => !/^[a-z][a-z0-9+.-]*:/i.test(target));
}

const documents = files('', /\.md$/).map(slashes).filter(path => !NOT_DOCUMENTS.some(rule => rule.test(path)));

/** The file or folder a link leads to, from the top of the repository, and its anchor. */
function target(from: string, link: string): { path: string; anchor: string } {
  const [file = '', anchor = ''] = link.split('#');
  const path = file === '' ? from : slashes(relative(root, resolve(root, dirname(from), decodeURIComponent(file))));
  return { path, anchor };
}

test('a heading\'s anchor is the one GitHub makes', () => {
  const text = ['# Two *plain* words', '## `GET /v1/items/<id>`, read', '## The <b>bold</b> one', '## A <<b>nested</b> tag', '## [A link](x.md) & more', '## Again', '## Again'].join('\n');
  assert.deepEqual([...anchors(text)], ['two-plain-words', 'get-v1itemsid-read', 'the-bold-one', 'a-nested-tag', 'a-link--more', 'again', 'again-1']);
});

test('every relative link in the documents leads to a file, a folder or a heading that exists', () => {
  const broken: string[] = [];
  for (const document of documents) {
    for (const link of links(read(document))) {
      const { path, anchor } = target(document, link);
      if (path.startsWith('..') || !existsSync(join(root, path))) broken.push(`${document}: ${link}`);
      else if (anchor && path.endsWith('.md') && !anchors(read(path)).has(anchor)) broken.push(`${document}: ${link} (no such heading)`);
    }
  }
  assert.deepEqual(broken, []);
});

test('every document can be reached from the knowledge index', () => {
  const reached = new Set<string>();
  const queue = [INDEX];
  while (queue.length > 0) {
    const document = queue.pop()!;
    if (reached.has(document)) continue;
    reached.add(document);
    for (const link of links(read(document))) {
      const { path } = target(document, link);
      if (!existsSync(join(root, path))) continue;
      // A link to a folder leads to what lies directly in it, as it does on GitHub.
      if (statSync(join(root, path)).isDirectory()) queue.push(...documents.filter(other => dirname(other) === path.replace(/\/$/, '')));
      else if (documents.includes(path)) queue.push(path);
    }
  }
  assert.deepEqual(documents.filter(document => !reached.has(document)), [], `link these from ${INDEX} or a document it leads to`);
});

test('CONFIGURATION.md names every setting the apps read', () => {
  const documented = read('docs/engineering/CONFIGURATION.md');
  const settings = new Set<string>();
  for (const path of ['apps/api/src', 'apps/web/src', 'apps/mcp/src'].flatMap(dir => files(dir, /\.tsx?$/))) {
    const code = read(path);
    for (const [, name] of code.matchAll(/\benv\??\.([A-Z][A-Z0-9_]+)\b/g)) settings.add(name!);
    for (const [, name] of code.matchAll(/['"](POII_[A-Z0-9_]*[A-Z0-9])['"]/g)) settings.add(name!);
  }
  assert.ok(settings.size > 50, `only ${settings.size} settings found: the pattern no longer fits the code`);
  assert.deepEqual([...settings].filter(name => !documented.includes(`\`${name}\``)).sort(), []);
});

test('DATABASE.md names every table of the schema', () => {
  const documented = read('docs/architecture/DATABASE.md');
  const tables = files('apps/api/src/db/schema', /\.ts$/)
    .flatMap(path => [...read(path).matchAll(/\bpgTable\(\s*'([a-z0-9_]+)'/g)].map(match => match[1]!));
  assert.ok(tables.length > 50, `only ${tables.length} tables found: the pattern no longer fits the code`);
  assert.deepEqual(tables.filter(name => !documented.includes(`\`${name}\``)), []);
});

test('DECISIONS.md has a row for every decision record', () => {
  const register = read('docs/governance/DECISIONS.md');
  const records = readdirSync(join(root, 'docs/adr')).filter(name => /^\d{4}-.+\.md$/.test(name));
  assert.deepEqual(records.filter(name => !register.includes(`](../adr/${name})`)), []);
});
