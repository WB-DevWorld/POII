// What this server tells the API about the browser's address, for the sign-in rate limit (ADR-0009; ADR-0015 §8,
// Cloudflare proxy). The web app decides nothing here; it passes on two things exactly as it received them:
// - the right-most X-Forwarded-For entry, which Traefik appended: the peer that connected to Traefik (the browser, or
//   a Cloudflare edge server once the proxy is on). Anything a caller wrote further left is dropped.
// - CF-Connecting-IP, when it looks like an address. The API uses it only when POII_CLIENT_IP_HEADER=cf-connecting-ip
//   is set and the peer above is one of Cloudflare's published addresses; sent straight to the origin, it is ignored.

/** Characters an IPv4 or IPv6 address is written with, and its longest written length. */
const ADDRESS_LIKE = /^[0-9A-Fa-f:.]{2,45}$/;

export function clientAddressHeaders(header: (name: string) => string | null): Record<string, string> {
  const out: Record<string, string> = {};
  const peer = header('x-forwarded-for')?.split(',').map(part => part.trim()).filter(Boolean).pop();
  if (peer && peer.length <= 64) out['x-forwarded-for'] = peer;
  const cloudflare = header('cf-connecting-ip')?.trim();
  if (cloudflare && ADDRESS_LIKE.test(cloudflare)) out['cf-connecting-ip'] = cloudflare;
  return out;
}
