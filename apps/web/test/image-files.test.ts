// The web app's container build (apps/web/Dockerfile) type-checks every TypeScript file of apps/web, its tests too, and
// holds only apps/web and packages/contracts. An import from anywhere else passes every other check and then stops the
// image build, so it fails here first. Files read at run time (readFileSync) are not imports and are not meant.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const inImage = (path: string) => ['apps/web/', 'packages/contracts/'].some(folder => path.startsWith(folder));

test('no TypeScript file of the web app imports from a folder its container build does not hold', () => {
  const outside: string[] = [];
  let seen = 0;
  for (const folder of ['src', 'test']) {
    for (const entry of readdirSync(join(root, 'apps/web', folder), { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !/\.tsx?$/.test(entry.name)) continue;
      const file = join(entry.parentPath, entry.name);
      seen += 1;
      for (const [, path] of readFileSync(file, 'utf8').matchAll(/(?:\bfrom|\bimport|\bimport\(|\brequire\()\s*['"](\.{1,2}\/[^'"]+)['"]/g)) {
        const target = relative(root, resolve(dirname(file), path!)).replaceAll('\\', '/');
        if (!inImage(target)) outside.push(`${relative(root, file)} imports ${target}`);
      }
    }
  }
  assert.ok(seen > 100, `${seen} files looked at`);
  assert.deepEqual(outside, []);
});
