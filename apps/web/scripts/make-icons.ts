// Renders the PNG icons that make POII installable (ADR-0015 §10) from public/icon.svg, the same mark the header
// shows (BrandMark in src/components/Icon.tsx), with the Chromium of the Playwright dev dependency. Run it after
// changing the mark, and commit what it writes:
//
//   pnpm --filter @poii/web icons
//
// public/icons/
//   icon-192.png, icon-512.png   purpose "any": the tile as drawn, transparent outside its rounded corners.
//   icon-maskable-512.png        purpose "maskable": the brand colour edge to edge and the letter and dot without the
//                                tile, at the size they have on a tile of 80 % of the icon. They stay well inside the
//                                central safe zone (a circle of 80 % diameter) whatever shape a launcher cuts out.
//   apple-touch-icon.png         180 × 180 and opaque: iOS rounds the corners itself and shows transparency as black.
//                                The brand colour edge to edge, the letter and dot as on the full tile.
// test/install.test.ts checks the sizes against the manifest, the opacity and the safe zone.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { decodePng, encodePng } from './png';

const publicDir = join(__dirname, '..', 'public');
const svg = readFileSync(join(publicDir, 'icon.svg'), 'utf8');
const inner = /<svg\b[^>]*>([\s\S]*)<\/svg>/.exec(svg)?.[1];
const tile = /<rect\b[^>]*\/>/.exec(inner ?? '')?.[0];
const brand = tile && /\bfill="(#[0-9a-fA-F]{6})"/.exec(tile)?.[1];
if (!inner || !tile || !brand) throw new Error('public/icon.svg: expected a 64 × 64 tile (<rect … fill="#rrggbb"/>) and the mark on it');
const glyph = inner.replace(tile, '');

type Icon = { file: string; size: number; scale: number; fullBleed: boolean };

const ICONS: Icon[] = [
  { file: 'icon-192.png', size: 192, scale: 1, fullBleed: false },
  { file: 'icon-512.png', size: 512, scale: 1, fullBleed: false },
  { file: 'icon-maskable-512.png', size: 512, scale: 0.8, fullBleed: true },
  { file: 'apple-touch-icon.png', size: 180, scale: 1, fullBleed: true },
];

/** The 64 × 64 mark at `scale` of a `size` square: the tile as drawn, or the brand colour edge to edge without it. */
function artwork({ size, scale, fullBleed }: Icon): string {
  const view = 64 / scale;
  const origin = 32 - view / 2;
  const content = fullBleed ? `<rect x="${origin}" y="${origin}" width="${view}" height="${view}" fill="${brand}"/>${glyph}` : inner!;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="${origin} ${origin} ${view} ${view}">${content}</svg>`;
}

async function main() {
  const outDir = join(publicDir, 'icons');
  mkdirSync(outDir, { recursive: true });
  const browser = await chromium.launch();
  try {
    for (const icon of ICONS) {
      const page = await browser.newPage({ viewport: { width: icon.size, height: icon.size }, deviceScaleFactor: 1 });
      await page.setContent(`<!doctype html><html><head><style>html,body{margin:0;background:transparent}svg{display:block}</style></head><body>${artwork(icon)}</body></html>`);
      const shot = await page.screenshot({ clip: { x: 0, y: 0, width: icon.size, height: icon.size }, omitBackground: !icon.fullBleed });
      await page.close();
      const png = encodePng(decodePng(shot));
      writeFileSync(join(outDir, icon.file), png);
      console.log(`${icon.file}: ${icon.size} × ${icon.size}, ${png.length} bytes (Chromium's own: ${shot.length})`);
    }
  } finally {
    await browser.close();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
