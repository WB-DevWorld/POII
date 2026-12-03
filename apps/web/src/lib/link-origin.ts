// The address a link made for someone else starts with: an invitation (ADR-0016 slice 1) or a share link (slice 2).
import { headers } from 'next/headers';
import { webOrigin } from './session';

/** The web app's address (WEB_BASE_URL), else the address this request came in on. */
export async function linkOrigin(): Promise<string> {
  const configured = webOrigin();
  if (configured) return configured;
  const incoming = await headers();
  const host = incoming.get('x-forwarded-host') ?? incoming.get('host') ?? 'localhost';
  const proto = incoming.get('x-forwarded-proto') ?? 'http';
  return `${proto}://${host}`;
}
