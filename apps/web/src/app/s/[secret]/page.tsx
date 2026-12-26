import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { SHARE_VIEWER_AGENT_HEADER, type SharedItem } from '@poii/contracts';
import { ProblemNotice } from '@/components/ProblemNotice';
import { clientAddressHeaders } from '@/app/signin/client-address';
import { apiJson, toProblem } from '@/lib/api';
import { formatTime } from '@/lib/format';
import { isShareSecret, sharedRefusal, type SharedRefusal } from '@/lib/share-links';
import s from './shared.module.css';
import { SharedConversationView, sharedKindWords, SharedPackView, SharedPictureView, SharedStoryView } from './SharedViews';

// The page a share link opens (ADR-0016 slice 2): one item, read only, for someone who has no account. The link's
// secret is the only credential, and the API checks it on every read; the proxy lets this page through without a
// session and the menu is not drawn. The secret is in the address, so the page never sends it on as a referrer (only
// POII's origin, strict-origin, so a form it sends without JavaScript still says it comes from POII), and it is
// never indexed or previewed with its contents: the title says only that something was shared, and there are no
// Open Graph tags. The API answers `no-store` and the web app's pages are `no-store` too (next.config.ts).

export const metadata: Metadata = {
  title: { absolute: 'Shared from POII' },
  referrer: 'strict-origin',
  robots: { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false } },
};
export const dynamic = 'force-dynamic';

/** The most of the visitor's user agent passed on: enough to tell a phone from a robot, which is all the API keeps. */
const AGENT_MAX = 512;

// A calm centred card, as the page for an address POII does not have (app/not-found.tsx).
function Refused({ refusal, code }: { refusal: SharedRefusal; code: string }) {
  return (
    <section className={`card empty ${s.short}`}>
      <h1>{refusal.title}</h1>
      <p data-testid="shared-refused" data-code={code}>{refusal.message}</p>
    </section>
  );
}

export default async function SharedPage({ params }: { params: Promise<{ secret: string }> }) {
  const { secret } = await params;
  if (!isShareSecret(secret)) return <Refused refusal={sharedRefusal('share_link_not_found')!} code="share_link_not_found" />;

  // Read as nobody: whoever is signed in in this browser, a link shows the same to everyone. The visitor's address
  // goes along as the sign-in page sends it, so the API's limit counts each visitor apart, and their user agent goes
  // in its own header, from which the API notes only a coarse kind of client.
  const incoming = await headers();
  const agent = incoming.get('user-agent');
  let item: SharedItem;
  try {
    item = await apiJson<SharedItem>(`/v1/shared/${secret}`, {
      anonymous: true,
      headers: {
        ...clientAddressHeaders(name => incoming.get(name)),
        ...(agent ? { [SHARE_VIEWER_AGENT_HEADER]: agent.slice(0, AGENT_MAX) } : {}),
      },
    });
  } catch (error) {
    const problem = toProblem(error);
    const refusal = sharedRefusal(problem.code);
    if (refusal) return <Refused refusal={refusal} code={problem.code} />;
    return (
      <section className={s.shared}>
        <h1>Shared from POII</h1>
        <ProblemNotice problem={problem} title="This page could not be loaded. Try again in a moment." />
      </section>
    );
  }

  // Under the title of every shared page: what the guest is reading and until when, and whether something is left out.
  const intro = (
    <>
      <p className={s.banner} data-testid="shared-banner">
        <strong>Shared with you from POII: {sharedKindWords(item.kind)}, read only.</strong>{' '}
        <span>This link works until {formatTime(item.expiresAt)}. Anyone who has it can read this page, so pass it on only to people who should.</span>
      </p>
      {item.withheld > 0 ? (
        <p className="notice" role="status" data-testid="shared-withheld" data-count={item.withheld}>
          {item.withheld === 1 ? '1 record is' : `${item.withheld} records are`} left out: {item.withheld === 1 ? 'it comes' : 'they come'} from material the
          owner keeps inside POII.
        </p>
      ) : null}
    </>
  );
  return (
    <section className={`page-narrow ${s.shared}`} data-testid="shared-page" data-kind={item.kind}>
      {item.kind === 'conversation' ? <SharedConversationView item={item} intro={intro} /> : null}
      {item.kind === 'story' ? <SharedStoryView item={item} intro={intro} /> : null}
      {item.kind === 'picture' ? <SharedPictureView item={item} intro={intro} /> : null}
      {item.kind === 'context_pack' ? <SharedPackView item={item} intro={intro} /> : null}
    </section>
  );
}
