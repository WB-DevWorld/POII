import { publicPageIndexed, sitemapXml } from '@/lib/public-page';

// Read per request, as robots.txt is. Without a page that may be indexed there is no sitemap.
export const dynamic = 'force-dynamic';

export function GET(): Response {
  const xml = sitemapXml(publicPageIndexed());
  if (!xml) return new Response('Not found\n', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  return new Response(xml, { headers: { 'content-type': 'application/xml; charset=utf-8' } });
}
