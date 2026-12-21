// Share links (ADR-0016 slice 2): a read-only link that opens one item to someone who has no account. The owner makes
// and turns off links on the Shared links pages (app/sharing); the guest opens /s/<secret> (app/s). These are the rules
// both sides need, kept apart from the pages so they can be tested. The API decides everything again: a link's secret
// is checked there, and what a guest sees is built there (docs/api.md, "Share links").
import type { ShareLinkKind, ShareLinkView } from '@poii/contracts';
import { formatTime } from './format';

/**
 * What the proxy adds to a shared page (/s/<secret>): never indexed or archived, and its address, which holds the
 * secret, never sent on as a referrer: only POII's origin is (strict-origin). Not `no-referrer`: a form the page sends
 * without JavaScript would then say Origin "null", which the proxy and Next's own check on server actions both refuse.
 * The page's meta tags say the same, and the API's answer carries X-Robots-Tag too.
 */
export const SHARED_PAGE_HEADERS = { 'x-robots-tag': 'noindex, nofollow, noarchive', 'referrer-policy': 'strict-origin' } as const;

/** A link's secret as POII makes it: `poii_shr_` and 32 random bytes in base64url. Anything else is not a link. */
const SHARE_SECRET = /^poii_shr_[A-Za-z0-9_-]{43}$/;

export function isShareSecret(value: string): boolean {
  return SHARE_SECRET.test(value);
}

/**
 * The full address of a new link, from the path the API answered with: only `/s/<secret>` on the web app's own
 * origin. Anything else (another path, a query, another host) is not shown, so a wrong answer never becomes a link.
 */
export function shareLinkUrl(path: string, origin: string): string | null {
  const match = /^\/s\/([^/?#]+)$/.exec(path);
  if (!match || !isShareSecret(match[1] ?? '')) return null;
  try {
    const base = new URL(origin);
    if (base.protocol !== 'http:' && base.protocol !== 'https:') return null;
    return new URL(path, base.origin).href;
  } catch {
    return null;
  }
}

/** How long a new link works, in days: the choices offered. The API's default is 30 days and its longest 365. */
export const EXPIRY_CHOICES = [1, 7, 30, 90, 365] as const;
export const DEFAULT_EXPIRY_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Kept off the longest choice, so the API, whose clock may run a little behind this one, never finds it too far. */
const MAX_MARGIN_MS = 60 * 1000;

/** When a link made now for `days` stops working; null when `days` is not one of the choices. */
export function expiryFor(days: number, now = new Date()): string | null {
  if (!(EXPIRY_CHOICES as readonly number[]).includes(days)) return null;
  const margin = days === EXPIRY_CHOICES[EXPIRY_CHOICES.length - 1] ? MAX_MARGIN_MS : 0;
  return new Date(now.getTime() + days * DAY_MS - margin).toISOString();
}

/** "1 day", "7 days", "1 year". */
export function expiryWords(days: number): string {
  if (days === 365) return '1 year';
  return days === 1 ? '1 day' : `${days} days`;
}

/** What the owner is about to share. A picture has no item of its own: it is the whole workspace, or one project. */
export type ShareTarget =
  | { kind: 'conversation' | 'story' | 'context_pack'; targetId: string }
  | { kind: 'picture'; projectId: string | null };

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The target named by the Shared links page's address (`?kind=&target=&project=`), or null when it names none. */
export function shareTarget(kind: string | undefined, target: string | undefined, project: string | undefined): ShareTarget | null {
  if (kind === 'picture') {
    if (target) return null;
    if (project === undefined || project === '') return { kind, projectId: null };
    return ID.test(project) ? { kind, projectId: project.toLowerCase() } : null;
  }
  if (kind !== 'conversation' && kind !== 'story' && kind !== 'context_pack') return null;
  if (project || !target || !ID.test(target)) return null;
  return { kind, targetId: target.toLowerCase() };
}

/** The Shared links page for one target, where the owner makes and turns off its links. */
export function sharingHref(target: ShareTarget): string {
  const search = new URLSearchParams({ kind: target.kind });
  if (target.kind === 'picture') {
    if (target.projectId) search.set('project', target.projectId);
  } else {
    search.set('target', target.targetId);
  }
  return `/sharing?${search.toString()}`;
}

/** The body of `POST /v1/share-links` for a target. */
export function createBody(target: ShareTarget, expiresAt: string, includeNeverSend: boolean) {
  return target.kind === 'picture'
    ? { kind: target.kind, ...(target.projectId ? { projectId: target.projectId } : {}), expiresAt, includeNeverSend }
    : { kind: target.kind, targetId: target.targetId, expiresAt, includeNeverSend };
}

/** Whether a link shows this target. The list can be asked for one kind and item, but not for a picture's project. */
export function isLinkFor(link: Pick<ShareLinkView, 'kind' | 'targetId' | 'projectId'>, target: ShareTarget): boolean {
  if (link.kind !== target.kind) return false;
  return target.kind === 'picture' ? link.projectId === target.projectId : link.targetId === target.targetId;
}

/** Where the item a link shows is in POII, for the owner (never for a guest, who has no account). */
export function itemHref(link: Pick<ShareLinkView, 'kind' | 'targetId' | 'projectId'>): string {
  switch (link.kind) {
    case 'conversation':
      return `/sources/${link.targetId}/read`;
    case 'story':
      return `/records/${link.targetId}`;
    case 'picture':
      return link.projectId ? `/picture?area=${link.projectId}` : '/picture';
    case 'context_pack':
      return `/export?run=${link.targetId}`;
  }
}

/**
 * What a link's item is called on Shared links and on the link's own page, as the API names it now (`targetTitle`,
 * `targetMadeAt`): the source's or record's title, the picture of every project or of one, when a pack was made. The
 * same words as the item's Share page. Without a name (the item is gone), only what kind of item it was.
 */
export function linkName(link: Pick<ShareLinkView, 'kind' | 'projectId' | 'targetTitle' | 'targetMadeAt'>): string {
  switch (link.kind) {
    case 'conversation':
      return link.targetTitle ?? 'A conversation';
    case 'story':
      return link.targetTitle ?? 'A record';
    case 'picture':
      if (!link.projectId) return 'The current picture, every project';
      return link.targetTitle ? `The current picture of ${link.targetTitle}` : 'The current picture of an area';
    case 'context_pack':
      return link.targetMadeAt ? `Context pack made ${formatTime(link.targetMadeAt)}` : 'A context pack';
  }
}

/** The kinds in the order the pages list them. */
export const SHARE_KINDS: readonly ShareLinkKind[] = ['conversation', 'story', 'picture', 'context_pack'];

/** The owner's words for the API's refusals when a link is made or turned off; null leaves the API's own words. */
export function shareProblemMessage(code: string, details?: unknown): string | null {
  switch (code) {
    case 'share_never_send': {
      const reason = details && typeof details === 'object' ? (details as { reason?: unknown }).reason : undefined;
      const what =
        reason === 'never_send_source'
          ? 'This conversation is never sent outside POII.'
          : reason === 'derived_record'
            ? 'This record comes from material that is never sent outside POII.'
            : reason === 'pack_touches_never_send'
              ? 'This pack holds sources or records that are never sent outside POII.'
              : 'This item is never sent outside POII.';
      return `${what} A link to it can only be made by including never-send material, which only the owner can choose.`;
    }
    case 'not_confirmed':
      return 'Only a confirmed record can be shared. A record waiting for review, or rejected, stays inside POII.';
    case 'not_a_context_pack':
      return 'Only a context pack can be shared this way, not a backup or the agent instructions.';
    case 'invalid_expiry':
      return 'Choose how long the link works, at most one year.';
    case 'role_not_allowed':
    case 'authority_required':
      return 'Only the owner shares items by link.';
    case 'not_found':
      return 'That item is not in POII any more.';
    default:
      return null;
  }
}

/** What a guest reads when a link does not open. No codes in the words: the code stays in the page's data. */
export type SharedRefusal = { title: string; message: string };

export function sharedRefusal(code: string): SharedRefusal | null {
  switch (code) {
    case 'share_link_not_found':
      return { title: 'This link does not work', message: 'Check that the whole link was copied. If it was, ask the person who sent it for a new one.' };
    case 'share_link_revoked':
      return { title: 'This link was turned off', message: 'The person who shared it turned it off. Ask them for a new link if you still need it.' };
    case 'share_link_expired':
      return { title: 'This link has expired', message: 'Links work for a set time. Ask the person who sent it for a new one if you still need it.' };
    case 'share_link_target_gone':
      return { title: 'What this link showed is gone', message: 'It was removed after the link was made.' };
    case 'share_link_withheld':
      return { title: 'This is no longer shared', message: 'Its owner has since kept it inside POII. Ask them if you need it.' };
    case 'rate_limited':
      return { title: 'Too many views just now', message: 'Wait a minute, then load the page again.' };
    default:
      return null;
  }
}
