// The coarse client class a share link's view log keeps (ADR-0016 §6): a browser on a desktop, a browser on a phone or
// tablet, a bot (a crawler or a chat app's link preview), or anything else. The user agent it is read from is never
// stored, logged or returned; only the class is.
import type { ShareViewerClient } from '@poii/contracts';

/** Crawlers and link-preview fetchers (chat apps unfurling a pasted link). */
const BOT = /bot\b|crawl|spider|slurp|facebookexternalhit|facebookcatalog|whatsapp|embedly|preview|headless|lighthouse|pingdom/i;
const BROWSER = /^Mozilla\/5\.0 \(.+\) (AppleWebKit|Gecko|Trident)/;
const MOBILE = /Mobi|Android|iPhone|iPad|iPod|Windows Phone/i;

/** Only the start of a user agent is read; it is never kept. */
const MAX_AGENT_CHARS = 512;

export function viewerClient(agent: string | undefined): ShareViewerClient {
  const value = (agent ?? '').slice(0, MAX_AGENT_CHARS).trim();
  if (!value) return 'other';
  if (BOT.test(value)) return 'bot';
  if (!BROWSER.test(value)) return 'other';
  return MOBILE.test(value) ? 'browser_mobile' : 'browser_desktop';
}
