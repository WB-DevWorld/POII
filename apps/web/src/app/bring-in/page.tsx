import type { Metadata } from 'next';
import { Icon } from '@/components/Icon';
import { PageHead } from '@/components/PageHead';
import s from './bring-in.module.css';

export const metadata: Metadata = { title: 'Bring in' };

/** The ways in, each at the address it has always had; this page only says which one fits what the person has. */
const ways = [
  {
    href: '/sources/new', icon: 'document', title: 'A note, a conversation or a file',
    text: 'Paste text you copied, or upload one file: text, a PDF, a Word, Excel or PowerPoint file, or a picture.',
  },
  {
    href: '/imports', icon: 'chat', title: 'A few conversations from ChatGPT or Claude',
    text: 'Choose the conversations.json of your data export and tick the conversations you want.',
  },
  {
    href: '/imports/library/new', icon: 'files', title: 'A whole export, or many files',
    text: 'Upload everything at once, read it first, then choose what to keep. Large files continue after a dropped connection.',
  },
] as const;

// One front door for bringing things in (ADR-0023 §5: "Bringing in must stay one step from Home"). Links only: no call
// to the API and no script of its own, so it opens at once and works without JavaScript.
export default function BringInPage() {
  return (
    <section>
      <PageHead title="Bring in">Choose what you have. POII keeps it exactly as it arrived, for you to read and mark what matters.</PageHead>
      <ul className={s.ways} data-testid="bring-in-ways">
        {ways.map(way => (
          <li key={way.href} className={s.way}>
            <span className={s.tile}><Icon name={way.icon} /></span>
            <span className={s.words}>
              <a className={s.title} href={way.href}>{way.title}</a>
              <span className={s.text}>{way.text}</span>
            </span>
            <span className={s.go}><Icon name="right" /></span>
          </li>
        ))}
      </ul>
      <p className={s.earlier}>
        Uploaded something before? <a href="/imports/library">Open the import library</a>
      </p>
    </section>
  );
}
