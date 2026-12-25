// Next 16 request proxy (the renamed middleware; Node.js runtime). Three jobs:
// 1. State-changing requests from another site are refused before they reach a route handler or action
//    (server actions additionally get Next's own Origin/Host check). ADR-0009.
// 2. Page navigations ask the API who is signed in; a 401 (local-signin without a valid session) redirects
//    to /signin and drops a dead cookie. With local-owner the API always answers 200, so nothing changes. ADR-0009.
// 3. Every response it handles, the sign-in pages included, gets a Content-Security-Policy with a fresh nonce,
//    and Strict-Transport-Security when WEB_BASE_URL is https (ADR-0015 §8; see lib/security-headers.ts).
//    Jobs 1 and 2 skip the sign-in pages, as they always have. Job 2 also skips opening an invitation (ADR-0016)
//    and a shared page (ADR-0016 slice 2). Both hold their secret in the address, so both get Referrer-Policy:
//    strict-origin, on every answer to their address; a shared page also gets X-Robots-Tag. A password reset link
//    (ADR-0009 Amendment 1) is handled as an invitation is. Job 2 skips the public page (lib/public-page.ts) and the
//    sitemap too: they say the same to everyone.
import { NextResponse, type NextRequest } from 'next/server';
import { OFFLINE_PATH } from '@/lib/offline';
import { ABOUT_PATH, INDEXED_PAGE_HEADERS, isPublicPath, publicPageIndexed } from '@/lib/public-page';
import { isHttpsBaseUrl, newNonce, pagePolicy, STRICT_TRANSPORT_SECURITY } from '@/lib/security-headers';
import { PATH_HEADER, SESSION_COOKIE, sessionHeaders } from '@/lib/session';
import { SHARED_PAGE_HEADERS } from '@/lib/share-links';
import { API_SESSION_CHECK_TIMEOUT_MS } from '@/lib/timeouts';

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);
// The answers the proxy makes itself depend on who asks (the sign-in redirect, the refusal): never kept by a shared
// cache such as Cloudflare's (ADR-0015 §8). Pages get the same from next.config.ts.
const NO_STORE = 'private, no-store, max-age=0';

function crossSite(request: NextRequest): boolean {
  const site = request.headers.get('sec-fetch-site');
  if (site === 'cross-site' || site === 'same-site') return true;
  const origin = request.headers.get('origin');
  if (!origin) return false;
  const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host');
  try {
    return new URL(origin).host !== host;
  } catch {
    return true;
  }
}

/**
 * Continue, telling server components which path was requested (for the sign-in redirect's `next`), and handing
 * Next this response's policy: Next takes the nonce for its own scripts from the request's policy header.
 */
function pass(request: NextRequest, policy: string) {
  const headers = new Headers(request.headers);
  headers.set(PATH_HEADER, `${request.nextUrl.pathname}${request.nextUrl.search}`);
  headers.set('content-security-policy', policy);
  return NextResponse.next({ request: { headers } });
}

/**
 * An invitation's address holds its secret: only POII's origin goes on as a referrer (strict-origin), never the
 * address. Sent as a header, so it holds from the first byte: the page's meta tag says the same but comes after its
 * stylesheets, which would otherwise go out under the shared policy with the whole address. Not `no-referrer`: a form
 * the page sends without JavaScript would then say Origin "null", which this proxy and Next's own check on server
 * actions both refuse; under strict-origin it names POII.
 */
const INVITATION_PAGE_HEADERS = { 'referrer-policy': 'strict-origin' } as const;

/** A page with headers of its own (its address holds a secret, or it may be indexed) gets them over the shared ones (next.config.ts). */
function withHeaders(response: NextResponse, headers: Readonly<Record<string, string>>): NextResponse {
  for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);
  return response;
}

/** The headers of a page whose address holds a secret (an invitation, a shared page), or null for any other. */
function secretPageHeaders(pathname: string): Readonly<Record<string, string>> | null {
  if (pathname.startsWith('/invitations/') || pathname.startsWith('/reset-password/')) return INVITATION_PAGE_HEADERS;
  if (pathname.startsWith('/s/')) return SHARED_PAGE_HEADERS;
  return null;
}

export async function proxy(request: NextRequest) {
  const https = isHttpsBaseUrl(process.env.WEB_BASE_URL);
  const policy = pagePolicy({ nonce: newNonce(), https, dev: process.env.NODE_ENV === 'development' });
  const response = await route(request, policy);
  response.headers.set('content-security-policy', policy);
  if (https) response.headers.set('strict-transport-security', STRICT_TRANSPORT_SECURITY);
  return response;
}

async function route(request: NextRequest, policy: string): Promise<NextResponse> {
  // The sign-in page and AccessLobby's return routes get the headers only: no session check (they are where a
  // missing session leads) and no cross-site refusal (AccessLobby's back-channel logout is a cross-site POST;
  // the sign-in actions have Next's own Origin check). This is the prefix the matcher used to leave out.
  if (request.nextUrl.pathname.startsWith('/signin')) return pass(request, policy);
  // The offline page names no one and is fetched by the service worker without a session (ADR-0015 §10, lib/offline).
  if ((request.method === 'GET' || request.method === 'HEAD') && request.nextUrl.pathname === OFFLINE_PATH) return pass(request, policy);
  // The public page and the sitemap name no one and ask the API nothing. The page may be in a search engine only where the
  // setting says so; otherwise it keeps the "noindex" every answer has (next.config.ts).
  if ((request.method === 'GET' || request.method === 'HEAD') && isPublicPath(request.nextUrl.pathname)) {
    const open = pass(request, policy);
    return request.nextUrl.pathname === ABOUT_PATH && publicPageIndexed() ? withHeaders(open, INDEXED_PAGE_HEADERS) : open;
  }
  // An invitation (ADR-0016) is opened by someone who has no session yet, so showing it needs none: the page checks
  // the link itself. Joining posts like any other change, so the cross-site refusal below still applies to it.
  // The same holds for a password reset link: its person cannot sign in.
  if (SAFE.has(request.method) && (request.nextUrl.pathname.startsWith('/invitations/') || request.nextUrl.pathname.startsWith('/reset-password/'))) {
    return withHeaders(pass(request, policy), INVITATION_PAGE_HEADERS);
  }
  // A shared page (ADR-0016 slice 2) is read by a guest who has no account: the link's secret in the address is the
  // only credential, and the page checks it with the API. It needs no session, is never indexed, and never passes its
  // address (the secret) on as a referrer. It takes no changes, so anything but reading it is handled as below.
  if (SAFE.has(request.method) && request.nextUrl.pathname.startsWith('/s/')) {
    return withHeaders(pass(request, policy), SHARED_PAGE_HEADERS);
  }
  if (!SAFE.has(request.method)) {
    if (crossSite(request)) {
      return NextResponse.json(
        { error: 'cross_site_request', message: 'Changes can only be made from POII itself.' },
        { status: 403, headers: { 'cache-control': NO_STORE } },
      );
    }
    // A post to an invitation or a shared page (joining, a choice at the page's foot) may answer with the page
    // again: the same headers, so that answer passes its address on no more than the page does.
    const own = secretPageHeaders(request.nextUrl.pathname);
    return own ? withHeaders(pass(request, policy), own) : pass(request, policy);
  }
  // Prefetches and RSC requests follow the same rule as full navigations: the page itself checks again.
  const session = request.cookies.get(SESSION_COOKIE)?.value;
  let status: number;
  try {
    const response = await fetch(`${process.env.API_INTERNAL_URL ?? 'http://localhost:3001'}/v1/me`, {
      headers: { accept: 'application/json', ...sessionHeaders(session) },
      cache: 'no-store',
      signal: AbortSignal.timeout(API_SESSION_CHECK_TIMEOUT_MS),
    });
    status = response.status;
  } catch {
    return pass(request, policy); // API unreachable or too slow: let the page render its own notice.
  }
  if (status !== 401) return pass(request, policy);
  const target = new URL('/signin', request.url);
  const next = `${request.nextUrl.pathname}${request.nextUrl.search}`;
  if (next !== '/') target.searchParams.set('next', next);
  const redirect = NextResponse.redirect(target);
  redirect.headers.set('cache-control', NO_STORE);
  if (session) redirect.cookies.delete(SESSION_COOKIE);
  return redirect;
}

export const config = {
  // Everything except Next internals, static files and the service worker script (those get their headers from
  // next.config.ts). The worker's script must never be redirected to sign-in: a browser refuses a redirected one.
  matcher: ['/((?!_next/static|_next/image|favicon\\.ico|manifest\\.webmanifest|sw\\.js$|icons/|.*\\.(?:png|svg|ico|webmanifest|txt)$).*)'],
};
