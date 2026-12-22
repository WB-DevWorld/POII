// Request primitives for the identity adapters (ADR-0009): owner-token secrets (random, SHA-256 at rest,
// constant-time comparison), bearer parsing, the CSRF check for POII's own cookie-authenticated mutations and
// the client address handed to Better Auth's rate limiter. Password hashing and sessions belong to Better
// Auth (better-auth.identity.ts); nothing here hashes passwords or issues sessions. No secret is ever logged.
import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { BlockList, isIP } from 'node:net';
import { AppError } from '../common/errors.js';
import type { IdentityRequest } from '../ports/identity.js';
import { CLOUDFLARE_IPV4_RANGES, CLOUDFLARE_IPV6_RANGES } from './identity-cloudflare-ranges.js';

// ----- owner-token secrets -------------------------------------------------------------------------

export const TOKEN_PREFIX = 'poii_';
const TOKEN_PATTERN = /^poii_[A-Za-z0-9_-]{43}$/;

export const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

/** Constant-time comparison of two hex digests of equal length. */
export function sameDigest(a: string, b: string): boolean {
  const left = Buffer.from(a, 'hex');
  const right = Buffer.from(b, 'hex');
  return left.length === right.length && left.length > 0 && timingSafeEqual(left, right);
}

/** An owner-token secret: `poii_` + 32 random bytes, base64url. */
export const newTokenSecret = (): string => `${TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;

export const isTokenSecret = (value: string): boolean => TOKEN_PATTERN.test(value);

// ----- secrets kept on the server (ADR-0012 Amendment 1, item 7) ---------------------------------

const SEALED_VERSION = 'v1';

/**
 * AES-256-GCM with a fresh 12-byte nonce. `context` (for example the session id and the column name) is bound as
 * associated data, so a sealed value moved to another row or column no longer opens. Output: `v1.<nonce>.<tag>.<data>`
 * in base64url. Nothing here logs.
 */
export function sealSecret(key: Buffer, plaintext: string, context: string): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from(context, 'utf8'));
  const data = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return [SEALED_VERSION, nonce, cipher.getAuthTag(), data].map(part => typeof part === 'string' ? part : part.toString('base64url')).join('.');
}

/** Opens a value from sealSecret; undefined when it was sealed with another key or context, or was changed. */
export function openSecret(key: Buffer, sealed: string, context: string): string | undefined {
  const parts = sealed.split('.');
  if (parts.length !== 4 || parts[0] !== SEALED_VERSION) return undefined;
  try {
    const [nonce, tag, data] = parts.slice(1).map(part => Buffer.from(part, 'base64url')) as [Buffer, Buffer, Buffer];
    if (nonce.length !== 12 || tag.length !== 16) return undefined;
    const decipher = createDecipheriv('aes-256-gcm', key, nonce);
    decipher.setAAD(Buffer.from(context, 'utf8'));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch {
    return undefined;
  }
}

// ----- request parsing -----------------------------------------------------------------------------

export const CSRF_HEADER = 'x-poii-csrf';

export function header(request: IdentityRequest, name: string): string | undefined {
  const value = request.headers[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

/** `Authorization: Bearer <secret>` → secret; any other Authorization header → 401. */
export function bearerSecret(request: IdentityRequest): string | undefined {
  const value = header(request, 'authorization');
  if (value === undefined) return undefined;
  const match = /^Bearer\s+(\S+)\s*$/i.exec(value);
  if (!match) throw new AppError(401, 'invalid_token', 'Authorization must be "Bearer <token>"');
  return match[1]!;
}

// ----- CSRF ----------------------------------------------------------------------------------------

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * CSRF check for POII's own cookie-authenticated mutations (everything under /v1 except Better Auth's
 * /v1/auth/*, which has its own Origin check). Three layers, any one failing rejects: Sec-Fetch-Site must not
 * say cross-site or same-site; an Origin, when present, must be the web app's; and the custom header
 * `x-poii-csrf: 1` must be present. HTML forms cannot set custom headers and the API answers no CORS
 * preflight, so a forged cross-site form or fetch never carries it. Bearer-token requests carry no ambient
 * credential and are exempt.
 */
export function assertNotCrossSite(request: IdentityRequest, trustedOrigins: readonly string[]): void {
  const method = (request.method ?? 'GET').toUpperCase();
  if (SAFE_METHODS.has(method)) return;
  const site = header(request, 'sec-fetch-site');
  if (site && site !== 'same-origin' && site !== 'none') {
    throw new AppError(403, 'csrf_rejected', 'Cross-site requests cannot change anything');
  }
  const origin = header(request, 'origin');
  if (origin !== undefined && !trustedOrigins.includes(origin)) {
    throw new AppError(403, 'csrf_rejected', 'The request came from an untrusted origin');
  }
  if (header(request, CSRF_HEADER) !== '1') {
    throw new AppError(403, 'csrf_rejected', `Cookie-authenticated changes need the ${CSRF_HEADER}: 1 header`);
  }
}

export function originOf(url: string): string | undefined {
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}

// ----- client address ------------------------------------------------------------------------------

/** The only header POII_CLIENT_IP_HEADER may name (ADR-0015 §8, Cloudflare proxy). */
export type ClientIpHeader = 'cf-connecting-ip';

/** Cloudflare's published ranges (identity-cloudflare-ranges.ts, refreshed by infra/scripts/cloudflare-ranges.mjs). */
const CLOUDFLARE = (() => {
  const list = new BlockList();
  for (const [family, ranges] of [['ipv4', CLOUDFLARE_IPV4_RANGES], ['ipv6', CLOUDFLARE_IPV6_RANGES]] as const) {
    for (const range of ranges) {
      const [network, bits] = range.split('/');
      list.addSubnet(network!, Number(bits), family);
    }
  }
  return list;
})();

/**
 * Exactly one IP address, as written (an IPv4-mapped IPv6 address `::ffff:a.b.c.d` as plain IPv4). Undefined for
 * anything else: no value, a repeated header, a list, a port, a zone or a name.
 */
function oneAddress(value: string | string[] | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (trimmed.length > 45) return undefined;
  const address = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(trimmed)?.[1] ?? trimmed;
  return isIP(address) && !address.includes('%') ? address : undefined;
}

/** True only for one address inside Cloudflare's published ranges. */
export function isCloudflareAddress(address: string | undefined): boolean {
  const one = oneAddress(address);
  if (!one) return false;
  try {
    return CLOUDFLARE.check(one, isIP(one) === 4 ? 'ipv4' : 'ipv6');
  } catch {
    return false;
  }
}

/**
 * The peer that connected to POII: the socket address, or, only when the API sits behind a trusted proxy
 * (POII_TRUST_PROXY=true, e.g. the web app), the right-most X-Forwarded-For entry that proxy appended.
 */
function peerAddress(headers: IdentityRequest['headers'], socketAddress: string | undefined, trustProxy: boolean): string | undefined {
  if (trustProxy) {
    const raw = headers['x-forwarded-for'];
    const forwarded = Array.isArray(raw) ? raw.join(',') : raw;
    const last = forwarded?.split(',').map(p => p.trim()).filter(Boolean).pop();
    if (last && last.length <= 64) return last;
  }
  return socketAddress;
}

/**
 * The address a request comes from, for Better Auth's rate limiter and session records: the peer (see peerAddress).
 * With `clientIpHeader` (POII_CLIENT_IP_HEADER=cf-connecting-ip), a request whose peer is one of Cloudflare's published
 * addresses is taken to come from the single address in that header instead, which Cloudflare's edge sets itself.
 * From any other peer the header is ignored, so nobody who reaches the origin directly can choose their address.
 * Undefined when nothing is known.
 */
export function clientAddress(
  headers: IdentityRequest['headers'], socketAddress: string | undefined, trustProxy: boolean, clientIpHeader: ClientIpHeader | null = null,
): string | undefined {
  const peer = peerAddress(headers, socketAddress, trustProxy);
  if (clientIpHeader && isCloudflareAddress(peer)) {
    const relayed = oneAddress(headers[clientIpHeader]);
    if (relayed) return relayed;
  }
  return peer;
}
