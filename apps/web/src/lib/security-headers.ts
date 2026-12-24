// Security headers for every web response (ADR-0015 §8 "Security"; target: rated A by a header scan).
//
// Where each header comes from:
// - src/proxy.ts runs for every page, server action and route handler. It makes a fresh nonce per request and
//   sets the Content-Security-Policy naming it (pagePolicy), and Strict-Transport-Security when WEB_BASE_URL is
//   https. It also puts the policy on the request, which is where Next reads the nonce for its own scripts.
//   Both depend on the request or on the runtime environment, so they cannot live in next.config.ts, whose
//   headers are fixed when the image is built.
// - next.config.ts adds SHARED_HEADERS to every response, static files included, and STATIC_FILE_POLICY to the
//   static files, which the proxy skips.
// Every page is rendered per request (the root layout waits for the request), so every page gets its own nonce.
// Nothing here changes caching: private pages stay `no-store` (next.config.ts).

export type HeaderPair = { key: string; value: string };

/** True only when WEB_BASE_URL is an https URL. Unset, unparsable or http gives false (no HSTS, no upgrade). */
export function isHttpsBaseUrl(webBaseUrl: string | undefined): boolean {
  if (!webBaseUrl) return false;
  try {
    return new URL(webBaseUrl).protocol === 'https:';
  } catch {
    return false;
  }
}

/** A fresh nonce: 16 random bytes, base64 (the characters Next accepts in `'nonce-…'`). */
export function newNonce(): string {
  let binary = '';
  for (const byte of crypto.getRandomValues(new Uint8Array(16))) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/**
 * The Content-Security-Policy of a page (and of anything else the proxy answers).
 * - Scripts: only those carrying this request's nonce, and the chunks they load ('strict-dynamic'; Next loads its
 *   chunks that way). 'self' only matters to browsers older than CSP level 3, which ignore 'strict-dynamic'.
 * - Styles: POII's own stylesheet and nonce-carrying style elements. No `style="…"` attributes, no inline CSS.
 * - Images: POII's own and data: URLs. Never a remote image, whatever an imported source contains.
 * - The browser talks to POII only (connect-src); no plugins, frames, <base> or posting forms elsewhere; no
 *   other site may frame POII.
 * - The service worker and the manifest come from POII (ADR-0015 §10). worker-src is named rather than left to its
 *   fallback, script-src, whose 'strict-dynamic' ignores 'self': registering /sw.js must not depend on how a browser
 *   applies that to a worker. manifest-src says outright what default-src already allows.
 * - `dev` (next dev only) adds what React's development build needs: eval for its error stacks, inline styles
 *   for Next's error overlay.
 */
export function pagePolicy({ nonce, https, dev = false }: { nonce: string; https: boolean; dev?: boolean }): string {
  const directives = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ''}`,
    dev ? "style-src 'self' 'unsafe-inline'" : `style-src 'self' 'nonce-${nonce}'`,
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "frame-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ];
  if (https) directives.push('upgrade-insecure-requests');
  return directives.join('; ');
}

/** One year, this host and its subdomains; deliberately not `preload` (that is hard to undo). */
export const STRICT_TRANSPORT_SECURITY = 'max-age=31536000; includeSubDomains';

/** Static files (scripts, stylesheets, the icon, the manifest) are never documents: they may load and run nothing. */
export const STATIC_FILE_POLICY = "default-src 'none'; frame-ancestors 'none'";

/** Paths of the static files the proxy skips (its matcher), which get STATIC_FILE_POLICY from next.config.ts. */
export const STATIC_FILE_SOURCES = ['/_next/static/:path*', '/icon.svg', '/manifest.webmanifest', '/favicon.ico', '/icons/:path*'];

/** The service worker's script (public/sw.js, ADR-0015 §10). The proxy skips it; next.config.ts gives it these headers. */
export const SERVICE_WORKER_SOURCE = '/sw.js';

/**
 * The service worker's own policy. A worker's policy is the one on its script's response, and it governs what the
 * worker itself does: every fetch() it makes (passing a page's request on, filling its cache) and any script it would
 * import or evaluate. It does not govern the pages the worker serves: a page gets the policy on the response it is
 * given. STATIC_FILE_POLICY's default-src 'none' would refuse every fetch, so each page would fall back to the offline
 * page. Everything the worker fetches is POII's own: pages, Next's build files, the icons and the manifest. Which
 * directive a browser checks when the worker passes on a page's request for a script, a stylesheet or an image is not
 * the same everywhere (connect-src, or that kind's own directive), so default-src 'self' covers each of them and still
 * refuses every other origin; there is no 'unsafe-eval'. frame-ancestors means nothing to a script and matches the
 * static files' policy for header scans.
 */
export const SERVICE_WORKER_POLICY = "default-src 'self'; frame-ancestors 'none'";

/**
 * The service worker's headers. `no-cache`: the browser and any shared cache ask POII again before using a copy, so
 * a new worker reaches devices at once (the browser also bypasses its own cache for it: `updateViaCache: 'none'`).
 */
export const SERVICE_WORKER_HEADERS: HeaderPair[] = [
  { key: 'Cache-Control', value: 'no-cache' },
  { key: 'Content-Security-Policy', value: SERVICE_WORKER_POLICY },
];

/** Powerful browser features switched off for POII and anything it could embed (RECORDING_PERMISSIONS: the one exception). */
const DENIED_FEATURES = [
  'accelerometer',
  'autoplay',
  'camera',
  'display-capture',
  'geolocation',
  'gyroscope',
  'hid',
  'idle-detection',
  'magnetometer',
  'microphone',
  'midi',
  'payment',
  'serial',
  'usb',
  'xr-spatial-tracking',
];

const permissions = (own: readonly string[] = []): HeaderPair => ({
  key: 'Permissions-Policy',
  value: DENIED_FEATURES.map(feature => `${feature}=(${own.includes(feature) ? 'self' : ''})`).join(', '),
});

/** The recorder (ADR-0029) alone may ask the person for the microphone and for a browser tab's sound. */
export const RECORDING_SOURCE = '/meetings/record';
export const RECORDING_PERMISSIONS = permissions(['microphone', 'display-capture']);

/** Headers that are the same on every response, static files included; the recorder's permissions replace one of them. */
export const SHARED_HEADERS: HeaderPair[] = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  permissions(),
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
  { key: 'Cross-Origin-Resource-Policy', value: 'same-origin' },
];
