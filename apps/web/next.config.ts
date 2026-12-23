import type { NextConfig } from 'next';
import { SIGNED_OUT_HEADER_RULE } from './src/lib/offline-sign-out';
import { RECORDING_PERMISSIONS, RECORDING_SOURCE, SERVICE_WORKER_HEADERS, SERVICE_WORKER_SOURCE, SHARED_HEADERS, STATIC_FILE_POLICY, STATIC_FILE_SOURCES } from './src/lib/security-headers';

const noStore = { key: 'Cache-Control', value: 'private, no-store, max-age=0' };

/**
 * ADR-0015 §8, Cloudflare proxy: "static files are cached; private pages stay no-store". Every path except the static
 * files (STATIC_FILE_SOURCES: Next's content-hashed build files, which Next itself marks immutable for a year, and the
 * public icons, install screenshots and manifest) is a page, a server action, a route handler or a redirect, and says no-store, so neither
 * Cloudflare nor any other shared cache keeps a copy. A page also carries a per-request nonce, so a copy would break.
 * The service worker's script (/sw.js, ADR-0015 §10) is neither: the same for everyone, but it must reach devices as
 * soon as it changes, so it says no-cache instead (SERVICE_WORKER_HEADERS). The offline page stays no-store like every
 * page; the worker keeps its own copy in the browser's Cache Storage, which no-store does not govern.
 */
export const PRIVATE_PATHS = '/:path((?!_next/static/|_next/image|icon\\.svg$|manifest\\.webmanifest$|favicon\\.ico$|sw\\.js$|icons/).*)';

// Release images are built with the 40-hex source commit in GIT_SHA (apps/web/Dockerfile). Naming the deployment
// after it lets Next notice a page that was loaded from the previous release and load the next page fully
// instead of mixing two builds. Local builds have no commit and keep Next's default.
const gitSha = process.env.GIT_SHA;
const deploymentId = gitSha && /^[0-9a-f]{40}$/.test(gitSha) ? gitSha : undefined;

const config: NextConfig = {
  output: 'standalone',
  ...(deploymentId ? { deploymentId } : {}),
  reactStrictMode: true,
  poweredByHeader: false,
  // Sources up to the API's 20 MB content limit and backups with inlined originals go through server actions.
  experimental: { serverActions: { bodySizeLimit: '64mb' } },
  async headers() {
    return [
      // Security headers (ADR-0015 §8). These are fixed at build time; the per-request ones (the page policy with
      // its nonce, HSTS) come from src/proxy.ts. See src/lib/security-headers.ts.
      { source: '/:path*', headers: SHARED_HEADERS },
      // Of two rules naming the same header, Next.js uses the later one.
      { source: RECORDING_SOURCE, headers: [RECORDING_PERMISSIONS] },
      ...STATIC_FILE_SOURCES.map(source => ({ source, headers: [{ key: 'Content-Security-Policy', value: STATIC_FILE_POLICY }] })),
      { source: SERVICE_WORKER_SOURCE, headers: SERVICE_WORKER_HEADERS },
      { source: PRIVATE_PATHS, headers: [noStore] },
      { source: '/', headers: [noStore] },
      // Nothing remains after sign-out (ADR-0015 §10): see src/lib/offline-sign-out.ts.
      SIGNED_OUT_HEADER_RULE,
    ];
  },
};

export default config;
