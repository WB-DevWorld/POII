'use server';

// Checking a record again (owner request 2026-12-23): how it held up, a note, and when to look next, through
// POST /v1/records/:id/reviews. Only a person with authority checks; the API refuses anyone else. A success goes back
// to the list with a fixed notice; a refusal comes back with the API's code in the address, shown in plain words.
import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import { ReviewOutcome, type RecordReviewView } from '@poii/contracts';
import { apiJson, toProblem } from '@/lib/api';
import { nextCheckAt, reviewsHref } from '@/lib/reviews';

const text = (fd: FormData, name: string): string => {
  const value = fd.get(name);
  return typeof value === 'string' ? value.trim() : '';
};

function goTo(href: string): never {
  try {
    refresh();
  } catch {
    // Outside a server action there is nothing kept to refresh.
  }
  redirect(href);
}

/** A link and the words for what was seen, or null when neither was given. POII stores the link and never opens it. */
function checkedAgainstOf(link: string, seen: string): { url: string | null; seen: string | null } | null {
  if (!link && !seen) return null;
  return { url: link || null, seen: seen || null };
}

/** `do` is the outcome pressed (or `later` for a date only), `record` the record, `next` the months to the next check. */
export async function reviewAction(fd: FormData): Promise<void> {
  const recordId = text(fd, 'record');
  const pressed = text(fd, 'do');
  const outcome = pressed === 'later' ? null : ReviewOutcome.safeParse(pressed).success ? pressed : undefined;
  const offset = Number(text(fd, 'offset')) || 0;
  if (!recordId || outcome === undefined) goTo(reviewsHref({ offset, problem: 'validation_failed' }));
  const nextReviewAt = nextCheckAt(text(fd, 'next'));
  if (outcome === null && !nextReviewAt) goTo(reviewsHref({ offset, problem: 'no_date' }));
  let problem: string | null = null;
  try {
    await apiJson<RecordReviewView>(`/v1/records/${encodeURIComponent(recordId)}/reviews`, {
      method: 'POST',
      body: { outcome, note: text(fd, 'note') || null, nextReviewAt, checkedAgainst: checkedAgainstOf(text(fd, 'link'), text(fd, 'seen')) },
    });
  } catch (error) {
    problem = toProblem(error).code;
  }
  goTo(problem ? reviewsHref({ offset, problem }) : reviewsHref({ offset, notice: 'reviewed' }));
}
