// The one public page (app/about): what POII is, for someone who is not signed in. It says the same to everyone, asks
// the API nothing and names no one. Only it may ever be in a search engine, and only where whoever runs this POII says
// so (POII_PUBLIC_PAGE_INDEXED=true); every other answer says "noindex" (lib/security-headers.ts SHARED_HEADERS), and a
// shared page says more than that (lib/share-links.ts). Kept free of React and Next so the request proxy can import it.
import { webOrigin } from './session';

export const ABOUT_PATH = '/about';
export const SITEMAP_PATH = '/sitemap.xml';

/** What the proxy lets anyone read without a session check. /robots.txt needs none either: the proxy's matcher skips .txt. */
export function isPublicPath(pathname: string): boolean {
  return pathname === ABOUT_PATH || pathname === SITEMAP_PATH;
}

/** Off unless the setting is exactly `true`: a POII someone runs for themselves is not in search engines by surprise. */
export function publicPageIndexed(value: string | undefined = process.env.POII_PUBLIC_PAGE_INDEXED): boolean {
  return value === 'true';
}

/** The header that takes the place of the shared "noindex", on the public page alone and only when it may be indexed. */
export const INDEXED_PAGE_HEADERS = { 'x-robots-tag': 'index, follow' } as const;

/**
 * robots.txt. It forbids nothing, on purpose: a robot that may not open a page never reads its "noindex", and may list
 * the bare address. The headers decide what is indexed. The sitemap is named only when there is one.
 */
export function robotsText(indexed: boolean, origin: string | undefined = webOrigin()): string {
  const lines = ['User-agent: *', 'Disallow:'];
  if (indexed && origin) lines.push('', `Sitemap: ${origin}${SITEMAP_PATH}`);
  return `${lines.join('\n')}\n`;
}

/** The sitemap, holding the public page and nothing else; null when it may not be indexed or POII's address is not set. */
export function sitemapXml(indexed: boolean, origin: string | undefined = webOrigin()): string | null {
  if (!indexed || !origin) return null;
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    `  <url><loc>${origin}${ABOUT_PATH}</loc></url>`,
    '</urlset>',
    '',
  ].join('\n');
}
