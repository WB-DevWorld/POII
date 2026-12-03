// Page weight, ADR-0015 "Targets": "JavaScript ≤ 170 KB compressed per page; reading-view HTML ≤ 100 KB before long
// content is paged in", measured by a bundle-size check in CI. The budgets, the list of known overruns and the
// arithmetic live here; two places use them:
//
// - scripts/check-page-weight.ts (`pnpm --filter @poii/web page-weight`, in CI right after `pnpm build`): the
//   JavaScript a first load of each page needs, for every page of the production build, from the list Next.js writes
//   at build time (.next/diagnostics/route-bundle-stats.json). Fast, needs no server, and no page can be left out.
// - test/page-weight.spec.ts (in the browser suite): a cold browser load of a sample of pages fetches no script that
//   list leaves out, so the list can be trusted; and the HTML of the reading view of a long source.
//
// test/page-weight.test.ts covers everything here.
//
// Units: 1 KB is 1,000 bytes, as browsers' developer tools count, the stricter of the two readings.
// Compression: JavaScript is weighed gzip-compressed at zlib's default level (6). That is what `next start` sends
// (Next's built-in compression is gzip only, and these numbers match the bytes it sends to within 0.2 KB), every
// browser accepts it, and it is larger than brotli, so a page within budget in gzip is within it in brotli too. Brotli
// is printed beside it for information. The HTML budget applies to the HTML as the browser receives it after
// decoding (the target names no compression for it); gzip is printed beside it.
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';

export const KB = 1000;
/** ADR-0015 Targets: JavaScript ≤ 170 KB compressed per page. */
export const JS_BUDGET_BYTES = 170 * KB;
/** ADR-0015 Targets: reading-view HTML ≤ 100 KB before long content is paged in. */
export const READING_HTML_BUDGET_BYTES = 100 * KB;

/**
 * A measurement known to be over its budget when this check was written. It is never reported as within budget: it is
 * printed as OVER BUDGET every time, and the check fails as soon as it grows more than GROWTH_ALLOWANCE above
 * `recordedBytes`, or once it is within budget again (then the entry has to go). Never add an entry to make a check
 * green without saying why in `why`, and never raise a budget instead.
 */
export type KnownOverBudget = {
  /** What was measured: `js <route>` or `html <case>`, as the checks name them. */
  id: string;
  /** The size measured when the entry was written (for HTML: decoded bytes; for JavaScript: gzip bytes). */
  recordedBytes: number;
  recordedOn: string;
  why: string;
};

/** How much a known overrun may grow before the check fails: room for small differences between machines and runs. */
export const GROWTH_ALLOWANCE = 0.05;

/**
 * Every JavaScript budget is met (the heaviest page, a source, needed 148.9 KB on 2026-12-03). The reading view of a
 * long source is not: test/page-weight.spec.ts measures it and these entries keep it from growing until it is paged
 * by size.
 */
export const KNOWN_OVER_BUDGET: readonly KnownOverBudget[] = [
  {
    id: 'html reading view: 400 messages of about 700 characters',
    recordedBytes: 333_700,
    recordedOn: '2026-12-03',
    why:
      'the reading view pages by blocks (120 a page), not by size, so the first page holds 119 of the 400 messages; and ' +
      "Next sends the page twice, as HTML and again as React's inline data (188 KB of it). 59.4 KB gzip",
  },
  {
    id: 'html reading view: 60 messages of about 5,000 characters',
    recordedBytes: 701_800,
    recordedOn: '2026-12-03',
    why:
      'paging counts blocks, not bytes, so 60 long messages make one page and the whole 306 KB text is sent at once, ' +
      "twice (HTML and React's inline data, 361 KB of it). 154.3 KB gzip",
  },
];

export type Verdict = {
  ok: boolean;
  /** within: at or under budget. known-over: over budget, a known gap that has not grown. over, grew, stale: failures. */
  status: 'within' | 'known-over' | 'over' | 'grew' | 'stale';
  message: string;
};

/** Measures `bytes` of `id` against `budget`, allowing only the known overruns, and only as large as they were. */
export function judge(id: string, bytes: number, budget: number, known: readonly KnownOverBudget[] = KNOWN_OVER_BUDGET, allowance = GROWTH_ALLOWANCE): Verdict {
  const entry = known.find(k => k.id === id);
  const size = `${kb(bytes)} KB against a budget of ${kb(budget)} KB`;
  if (bytes <= budget) {
    return entry
      ? { ok: false, status: 'stale', message: `${id}: ${size}, within budget now: remove its entry from KNOWN_OVER_BUDGET (scripts/page-weight.ts)` }
      : { ok: true, status: 'within', message: `${id}: ${size}` };
  }
  if (!entry) return { ok: false, status: 'over', message: `${id}: ${size}, over budget` };
  const ceiling = Math.floor(entry.recordedBytes * (1 + allowance));
  if (bytes > ceiling) {
    return {
      ok: false,
      status: 'grew',
      message: `${id}: ${size}, a known overrun that grew from ${kb(entry.recordedBytes)} KB (recorded ${entry.recordedOn}) past ${kb(ceiling)} KB`,
    };
  }
  // Smaller than recorded by more than the allowance: still passes (it fails only on growth), but says how to tighten it.
  const shrunk = bytes < entry.recordedBytes * (1 - allowance) ? `. Smaller than recorded now: set recordedBytes to ${bytes} to keep the guard tight` : '';
  return {
    ok: true,
    status: 'known-over',
    message: `${id}: ${size}, OVER BUDGET, known since ${entry.recordedOn} (${kb(entry.recordedBytes)} KB): ${entry.why}${shrunk}`,
  };
}

/** Bytes as KB with one decimal. */
export function kb(bytes: number): string {
  return (bytes / KB).toFixed(1);
}

export type Sizes = { raw: number; gzip: number; brotli: number };

/** The size of a file as stored, gzip-compressed at zlib's default level (6) and brotli-compressed at quality 11. */
export function compressedSizes(bytes: Uint8Array): Sizes {
  return {
    raw: bytes.byteLength,
    gzip: gzipSync(bytes).byteLength,
    brotli: brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).byteLength,
  };
}

/** Where Next.js 16 writes, after a Turbopack build, the JavaScript files each route needs on a first load. */
export const BUNDLE_STATS_FILE = '.next/diagnostics/route-bundle-stats.json';

export type RouteChunks = {
  route: string;
  /** Next's own total of the uncompressed files: the check confirms it reads the same files. */
  uncompressedBytes: number;
  /** Paths relative to the web app, with forward slashes: `.next/static/chunks/….js`. */
  chunks: string[];
};

/**
 * Reads route-bundle-stats.json: `[{ route, firstLoadUncompressedJsBytes, firstLoadChunkPaths }]`. The file is
 * Next's own and undocumented, so anything unexpected stops the check with a message rather than measuring less.
 */
export function parseBundleStats(json: unknown): RouteChunks[] {
  const fail = (why: string): never => {
    throw new Error(`${BUNDLE_STATS_FILE}: ${why}. Next.js may have changed what it writes there; adapt scripts/page-weight.ts.`);
  };
  if (!Array.isArray(json) || json.length === 0) fail('expected a non-empty list of routes');
  return (json as unknown[]).map((row, i) => {
    const r = row as Record<string, unknown> | null;
    if (!r || typeof r.route !== 'string' || !r.route.startsWith('/')) return fail(`entry ${i} has no route`);
    if (typeof r.firstLoadUncompressedJsBytes !== 'number') return fail(`${r.route} has no firstLoadUncompressedJsBytes`);
    const paths = r.firstLoadChunkPaths;
    if (!Array.isArray(paths) || paths.length === 0 || !paths.every(p => typeof p === 'string')) return fail(`${r.route} has no firstLoadChunkPaths`);
    return { route: r.route, uncompressedBytes: r.firstLoadUncompressedJsBytes, chunks: [...new Set((paths as string[]).map(chunkPath))] };
  });
}

/** `.next\static\chunks\a.js` (Windows) or `.next/static/chunks/a.js`: always the latter, and only build files. */
export function chunkPath(path: string): string {
  const p = path.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!/^\.next\/static\/[^\s]+\.js$/.test(p) || p.split('/').includes('..')) {
    throw new Error(`${BUNDLE_STATS_FILE}: not a JavaScript file of the build: ${path}`);
  }
  return p;
}

/** The address a browser loads a build file from: `.next/static/chunks/a.js` is served at `/_next/static/chunks/a.js`. */
export function chunkUrlPath(chunk: string): string {
  return `/_next/${chunk.slice('.next/'.length)}`;
}

/**
 * The route of a page file under src/app: `src/app/sources/[id]/read/page.tsx` is `/sources/[id]/read`. Route groups
 * `(name)` and parallel-route slots `@name` add nothing to the address, as in Next. Not a page file: null.
 */
export function routeOfPage(file: string): string | null {
  const parts = file.replace(/\\/g, '/').split('/');
  const app = parts.lastIndexOf('app');
  const name = parts[parts.length - 1] ?? '';
  if (app < 0 || !/^page\.(tsx|ts|jsx|js|mdx)$/.test(name)) return null;
  const segments = parts.slice(app + 1, -1).filter(s => !(s.startsWith('(') && s.endsWith(')')) && !s.startsWith('@'));
  return `/${segments.join('/')}`;
}

export type RouteWeight = { route: string; chunks: string[]; raw: number; gzip: number; brotli: number };

/** Each route's total over the files it needs, each file once, heaviest first. */
export function routeWeights(routes: readonly RouteChunks[], sizeOf: (chunk: string) => Sizes): RouteWeight[] {
  return routes
    .map(r => {
      const chunks = [...new Set(r.chunks)];
      const total = { raw: 0, gzip: 0, brotli: 0 };
      for (const c of chunks) {
        const s = sizeOf(c);
        total.raw += s.raw;
        total.gzip += s.gzip;
        total.brotli += s.brotli;
      }
      return { route: r.route, chunks, ...total };
    })
    .sort((a, b) => b.gzip - a.gzip || a.route.localeCompare(b.route));
}

/** A plain-text table, columns padded, numbers right-aligned. */
export function formatTable(header: readonly string[], rows: readonly (readonly string[])[]): string {
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map(r => (r[i] ?? '').length)));
  const numeric = header.map((_, i) => rows.length > 0 && rows.every(r => /^[\d.]+$/.test(r[i] ?? '')));
  const line = (cells: readonly string[]) =>
    cells
      .map((c, i) => (numeric[i] ? c.padStart(widths[i]!) : c.padEnd(widths[i]!)))
      .join('  ')
      .trimEnd();
  return [line(header), widths.map(w => '-'.repeat(w)).join('  '), ...rows.map(line)].join('\n');
}
