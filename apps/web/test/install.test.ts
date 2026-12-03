// Unit tests of the installable app (ADR-0015 §10), against the files in public/: the manifest, and every icon and
// screenshot it lists. Each file exists and is exactly the size it declares (a PNG's IHDR chunk, not its name).
// There is a maskable icon whose mark stays inside the safe zone, the Apple touch icon is 180 × 180 and opaque, and
// icon.svg is the mark the header shows. The browser suite (test/install.spec.ts) checks that the running app links
// and serves them; scripts/make-icons.ts and test/install-screenshots.spec.ts make them.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { COLOUR, decodePng, encodePng, pngInfo, type Rgba } from '../scripts/png';

const webDir = join(__dirname, '..');
const publicDir = join(webDir, 'public');

type ImageResource = { src: string; sizes: string; type: string; purpose?: string; form_factor?: string; label?: string };
type Manifest = Record<string, unknown> & { icons: ImageResource[]; screenshots: ImageResource[] };

const manifest = JSON.parse(readFileSync(join(publicDir, 'manifest.webmanifest'), 'utf8')) as Manifest;

/** The file in public/ behind a root-relative URL of the manifest. */
function publicFile(src: string): string {
  assert.match(src, /^\/[A-Za-z0-9_.-]+(\/[A-Za-z0-9_.-]+)*$/, `${src}: a plain path from the root`);
  assert.ok(!src.split('/').includes('..'), src);
  const path = join(publicDir, ...src.split('/').filter(Boolean));
  assert.ok(existsSync(path), `${src}: no such file in public/`);
  return path;
}

/** "192x192" → [192, 192]. */
function declared(sizes: string): [number, number] {
  const match = /^(\d+)x(\d+)$/.exec(sizes);
  assert.ok(match, `"${sizes}": one size, as WIDTHxHEIGHT`);
  return [Number(match[1]), Number(match[2])];
}

function checkPng(resource: ImageResource) {
  assert.equal(resource.type, 'image/png', resource.src);
  assert.match(resource.src, /\.png$/, resource.src);
  // Files under /icons/ and *.png stay outside the request proxy (its matcher), so they load without a session.
  assert.match(resource.src, /^\/icons\//, `${resource.src}: under /icons/`);
  const info = pngInfo(readFileSync(publicFile(resource.src)));
  const [width, height] = declared(resource.sizes);
  assert.deepEqual([info.width, info.height], [width, height], `${resource.src}: its real size is what the manifest declares`);
  assert.equal(info.bitDepth, 8, resource.src);
  return info;
}

test('the manifest names the app, where it opens, its language and its colours', () => {
  assert.equal(manifest.id, '/');
  assert.equal(manifest.name, 'POII');
  assert.equal(manifest.short_name, 'POII');
  assert.equal(manifest.lang, 'en');
  assert.equal(manifest.start_url, '/');
  assert.equal(manifest.scope, '/');
  assert.equal(manifest.display, 'standalone');
  assert.match(String(manifest.theme_color), /^#[0-9a-f]{6}$/);
  assert.match(String(manifest.background_color), /^#[0-9a-f]{6}$/);
  assert.ok(typeof manifest.description === 'string' && manifest.description.length > 20 && manifest.description.length <= 160);
});

test('every icon exists and is the size it declares; there are 192 and 512 icons, a maskable one and the SVG', () => {
  assert.ok(manifest.icons.length > 0);
  for (const icon of manifest.icons) {
    assert.ok(['any', 'maskable'].includes(icon.purpose ?? 'any'), `${icon.src}: purpose ${icon.purpose}`);
    if (icon.type === 'image/svg+xml') {
      assert.equal(icon.sizes, 'any', icon.src);
      assert.match(readFileSync(publicFile(icon.src), 'utf8'), /^<svg\b[^>]*viewBox="0 0 64 64"/, icon.src);
    } else {
      const info = checkPng(icon);
      assert.equal(info.width, info.height, `${icon.src}: square`);
    }
  }
  const png = (purpose: string, size: number) => manifest.icons.some(icon => icon.type === 'image/png' && (icon.purpose ?? 'any') === purpose && icon.sizes === `${size}x${size}`);
  assert.ok(png('any', 192), 'a 192 × 192 PNG icon for any purpose');
  assert.ok(png('any', 512), 'a 512 × 512 PNG icon for any purpose');
  assert.ok(png('maskable', 512), 'a 512 × 512 maskable PNG icon');
  assert.ok(manifest.icons.some(icon => icon.type === 'image/svg+xml' && icon.purpose === 'any'), 'the SVG icon stays');
});

test('every screenshot exists and is the size it declares; one is wide and one narrow, each with a label', () => {
  for (const screenshot of manifest.screenshots) {
    const info = checkPng(screenshot);
    assert.ok(screenshot.label && screenshot.label.length <= 100, `${screenshot.src}: a short label`);
    // Chrome shows install screenshots from 320 to 3840 pixels on each side, the long side at most 2.3 times the short.
    assert.ok(Math.min(info.width, info.height) >= 320 && Math.max(info.width, info.height) <= 3840, screenshot.src);
    assert.ok(Math.max(info.width, info.height) / Math.min(info.width, info.height) <= 2.3, screenshot.src);
    if (screenshot.form_factor === 'wide') assert.ok(info.width > info.height, `${screenshot.src}: wide is landscape`);
    else if (screenshot.form_factor === 'narrow') assert.ok(info.height > info.width, `${screenshot.src}: narrow is portrait`);
    else assert.fail(`${screenshot.src}: form_factor ${screenshot.form_factor}`);
  }
  assert.ok(manifest.screenshots.some(s => s.form_factor === 'wide'), 'a wide screenshot');
  assert.ok(manifest.screenshots.some(s => s.form_factor === 'narrow'), 'a narrow screenshot');
});

test('the maskable icon is opaque and keeps its mark inside the safe zone, a circle of 80% diameter', () => {
  const icon = manifest.icons.find(i => i.purpose === 'maskable')!;
  const image = decodePng(readFileSync(publicFile(icon.src)));
  const { width, height, data } = image;
  const background = Array.from(data.subarray(0, 4));
  const radius = 0.4 * width;
  let mark = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      assert.equal(data[o + 3], 255, `pixel ${x},${y} is opaque`);
      const differs = [0, 1, 2].some(c => Math.abs(data[o + c]! - background[c]!) > 8);
      if (!differs) continue;
      mark++;
      const distance = Math.hypot(x + 0.5 - width / 2, y + 0.5 - height / 2);
      assert.ok(distance <= radius, `pixel ${x},${y} of the mark is ${distance.toFixed(1)} px from the centre, outside the safe zone (${radius} px)`);
    }
  }
  assert.ok(mark > width * height * 0.05, 'the mark is there');
  assert.equal(`#${background.slice(0, 3).map(c => c.toString(16).padStart(2, '0')).join('')}`, manifest.theme_color, 'the background is the theme colour');
});

test('the Apple touch icon is 180 × 180 and opaque', () => {
  const info = pngInfo(readFileSync(publicFile('/icons/apple-touch-icon.png')));
  assert.deepEqual([info.width, info.height], [180, 180]);
  assert.equal(info.transparency, false, 'no alpha channel and no transparent palette entry: iOS shows transparency as black');
});

test('icon.svg is the mark the header shows (BrandMark), in the brand colour', () => {
  const svg = readFileSync(join(publicDir, 'icon.svg'), 'utf8');
  const component = readFileSync(join(webDir, 'src', 'components', 'Icon.tsx'), 'utf8');
  const css = readFileSync(join(webDir, 'src', 'app', 'globals.css'), 'utf8');
  const fromSvg = {
    rx: /<rect width="64" height="64" rx="([\d.]+)"/.exec(svg)?.[1],
    d: /<path d="([^"]+)"/.exec(svg)?.[1],
    stroke: /<path [^>]*stroke-width="([\d.]+)"/.exec(svg)?.[1],
    dot: /<circle (cx="[\d.]+" cy="[\d.]+" r="[\d.]+")/.exec(svg)?.[1],
  };
  const fromComponent = {
    rx: /className="brand-mark-tile" width="64" height="64" rx="([\d.]+)"/.exec(component)?.[1],
    d: /className="brand-mark-line" d="([^"]+)"/.exec(component)?.[1],
    stroke: /className="brand-mark-line" [^>]*strokeWidth="([\d.]+)"/.exec(component)?.[1],
    dot: /className="brand-mark-dot" (cx="[\d.]+" cy="[\d.]+" r="[\d.]+")/.exec(component)?.[1],
  };
  assert.ok(Object.values(fromComponent).every(Boolean), 'BrandMark found in src/components/Icon.tsx');
  assert.deepEqual(fromSvg, fromComponent);
  const tile = /<rect [^>]*fill="(#[0-9a-f]{6})"/i.exec(svg)?.[1]?.toLowerCase();
  assert.equal(tile, /--brand:\s*(#[0-9a-f]{6})/i.exec(css)?.[1]?.toLowerCase(), 'the tile is the brand colour of the light theme');
  assert.equal(tile, manifest.theme_color);
});

test('the PNG encoder is lossless and picks a palette, RGB or RGBA', () => {
  const image = (width: number, height: number, pixel: (x: number, y: number) => [number, number, number, number]): Rgba => {
    const data = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set(pixel(x, y), (y * width + x) * 4);
    return { width, height, data };
  };
  const cases: Array<[string, Rgba, number, boolean]> = [
    ['few colours, some see-through', image(21, 13, (x, y) => [(x % 7) * 30, (y % 5) * 50, 90, x % 3 === 0 ? 0 : x % 3 === 1 ? 128 : 255]), COLOUR.palette, true],
    ['few colours, opaque', image(16, 16, x => [x * 16, 40, 200, 255]), COLOUR.palette, false],
    ['many colours, opaque', image(40, 30, (x, y) => [x * 6, y * 8, (x * y) % 256, 255]), COLOUR.rgb, false],
    ['many colours, some see-through', image(40, 30, (x, y) => [x * 6, y * 8, (x + y) % 256, (x * 7) % 256]), COLOUR.rgba, true],
  ];
  for (const [what, original, colourType, transparency] of cases) {
    const file = encodePng(original);
    assert.deepEqual(pngInfo(file), { width: original.width, height: original.height, bitDepth: 8, colourType, transparency }, what);
    assert.deepEqual(decodePng(file), original, what);
  }
  assert.throws(() => pngInfo(Buffer.from('not a png')), /not a PNG file/);
  const broken = encodePng(cases[0]![1]);
  broken[20] = broken[20]! ^ 0xff;
  assert.throws(() => pngInfo(broken), /bad CRC/);
});
