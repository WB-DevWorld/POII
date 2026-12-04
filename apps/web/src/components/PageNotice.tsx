import { noticeLinkText, noticeText, warningNotices } from '@/lib/notices';
import { ArrivalFocus } from './ArrivalFocus';

/** The id of the notice an action leaves on the page it returns to; it takes focus when focus was lost (ArrivalFocus). */
const PAGE_NOTICE_ID = 'page-notice';

/**
 * The notice a redirect asked for (`?notice=<key>`). `link`: where the one more step a notice asks for is taken
 * (lib/notices.ts noticeLinkText names it); shown only for a notice that has such words, and only when the page knows
 * where that step is.
 */
export function PageNotice({ notice, link }: { notice: string | string[] | undefined; link?: string | null }) {
  const text = noticeText(notice);
  if (!text) return null;
  const tone = typeof notice === 'string' && warningNotices.has(notice) ? 'notice warn' : 'notice ok';
  const linkText = typeof notice === 'string' && link ? noticeLinkText[notice] : undefined;
  return (
    <>
      <p className={tone} role="status" data-testid="notice" data-notice={String(notice)} id={PAGE_NOTICE_ID} tabIndex={-1}>
        {text}
        {linkText ? (
          <>
            {' '}
            <a href={link!} data-testid="notice-link">
              {linkText}
            </a>
          </>
        ) : null}
      </p>
      <ArrivalFocus target={PAGE_NOTICE_ID} />
    </>
  );
}
