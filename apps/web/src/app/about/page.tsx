import type { Metadata } from 'next';
import { ABOUT_PATH, publicPageIndexed } from '@/lib/public-page';
import { webOrigin } from '@/lib/session';
import s from './about.module.css';

// What POII is, for someone who is not signed in (lib/public-page.ts). The same for everyone: it asks the API nothing,
// and says nothing about this POII, its people or whether the reader is signed in. Every statement here is about what
// is built; who can see what follows docs/security/SECURITY_AND_PRIVACY.md. A change there may need one here.
//
// "Sign in" leads to "/", which sends someone without a session on to the sign-in page. Not to the sign-in page itself:
// that one clears what the device keeps for reading offline, which someone who is signed in would lose.

const title = 'What POII is';
const description = 'POII keeps what you said, what you decided and where it came from, so you and any AI you use can pick up where you stopped.';

export function generateMetadata(): Metadata {
  const origin = webOrigin();
  return {
    title,
    description,
    robots: publicPageIndexed() ? { index: true, follow: true } : { index: false, follow: false },
    // Previews need full addresses, so they are left out while POII does not know its own (WEB_BASE_URL).
    ...(origin
      ? {
          metadataBase: new URL(origin),
          alternates: { canonical: ABOUT_PATH },
          openGraph: {
            type: 'website', siteName: 'POII', title, description, url: ABOUT_PATH,
            images: [{ url: '/icons/icon-512.png', width: 512, height: 512, alt: 'The POII mark' }],
          },
          twitter: { card: 'summary' },
        }
      : {}),
  };
}

export default function AboutPage() {
  return (
    <>
      <section data-testid="about">
        <h1>Decisions get lost in chats. POII keeps them.</h1>
        <p className="lede" data-testid="page-purpose">{description}</p>
        <p>
          You settle something in a long chat, with a person or with an AI. Weeks later you change your mind in another one. Soon
          nobody can say which decision counts, or find the words behind it.
        </p>
        <p className={s.signin}>
          <a className="button" href="/">Sign in</a>
        </p>
      </section>

      <section aria-labelledby="example">
        <h2 id="example">A small example</h2>
        <p className="hint">Made up, to show the idea.</p>
        <ol className={s.example} data-testid="about-example">
          <li className={s.moment}>
            <p className={s.when}>3 March, in a chat</p>
            <p className={s.said}>
              Two of us work late on Mondays, so <mark>let’s hold the book club on Thursdays</mark>.
            </p>
            <div className={s.record}>
              <p className={s.tags}>
                <span className="tag open">Decision</span>
                <span className="tag">Replaced</span>
              </p>
              <h3>The book club meets on Thursdays</h3>
              <p className={s.source}>Quoted from the chat of 3 March: “let’s hold the book club on Thursdays”</p>
            </div>
          </li>
          <li className={s.moment}>
            <p className={s.when}>21 April, in another chat</p>
            <p className={s.said}>
              Thursdays clash with choir now. <mark>Let’s move the book club to Tuesdays</mark>.
            </p>
            <div className={s.record}>
              <p className={s.tags}>
                <span className="tag open">Decision</span>
                <span className="tag ok">Confirmed</span>
              </p>
              <h3>The book club meets on Tuesdays</h3>
              <p className={s.source}>Quoted from the chat of 21 April: “Let’s move the book club to Tuesdays”</p>
              <p className={s.source}>Replaces: The book club meets on Thursdays</p>
            </div>
          </li>
        </ol>
        <p>Look up the book club and you find Tuesdays. The earlier decision is still there, marked as replaced, with the words it came from.</p>
      </section>

      <section aria-labelledby="how">
        <h2 id="how">How it works</h2>
        <ol className={s.steps}>
          <li>
            <h3>Bring in a chat or a document</h3>
            <p>Paste it or upload it. POII keeps the original text as it was.</p>
          </li>
          <li>
            <h3>Mark what matters, and confirm it</h3>
            <p>A decision, a fact, a requirement or an open question, each with the exact words it rests on.</p>
          </li>
          <li>
            <h3>Come back to what counts now</h3>
            <p>See the current decisions and what is still open, or pass them on to a colleague or an AI with the quotes attached.</p>
          </li>
        </ol>
      </section>

      <section aria-labelledby="not">
        <h2 id="not">What POII does not do</h2>
        <ul className={s.points}>
          <li>It does not decide for you. An AI can suggest a decision, but only a person can confirm it.</li>
          <li>It does not collect your chats by itself. You bring them in, or set up a tool that does.</li>
          <li>It does not hide a change of mind. A replaced decision stays, marked as replaced.</li>
        </ul>
      </section>

      <section aria-labelledby="who">
        <h2 id="who">Who can see your data</h2>
        <ul className={s.points}>
          <li>
            <strong>The people in your POII.</strong> There is no open sign-up: the owner invites each person, and everyone invited can
            read what is in it. The owner can remove a person at any time.
          </li>
          <li>
            <strong>Anyone the owner gives a link to.</strong> A shared link shows one item, to read only. It ends on a set day, and
            the owner can turn it off sooner.
          </li>
          <li>
            <strong>An AI, only if a person agrees.</strong> POII works with AI switched off. When it is on, nothing is sent until a
            person agrees, and POII shows exactly what was sent. What you mark “Never send to AI” is never sent.
          </li>
          <li>
            <strong>Tools you connect.</strong> A program or an assistant can read POII only with access that a person here gave it and
            can take back. It can never confirm a decision.
          </li>
          <li>
            <strong>Whoever runs the server.</strong> Your data is stored on the server this POII runs on, so the people who look after
            that server can reach it.
          </li>
        </ul>
        <p className={s.signin}>
          <a className="button" href="/">Sign in</a>
        </p>
        <p className="hint">No login yet? Ask the owner of this POII for an invitation.</p>
      </section>
    </>
  );
}
