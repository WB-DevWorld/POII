'use server';

// Group proposals and votes (owner request 2026-12-23): put a record to a vote, vote, or close a vote, through the
// API. A vote never confirms or rejects a record; confirming stays on the record's own page. A success goes back to
// the list with a fixed notice; a refusal comes back with the API's code in the address, shown in plain words.
import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import { VoteChoice, type PollView } from '@poii/contracts';
import { apiJson, toProblem } from '@/lib/api';
import { closesAtFor, votesHref } from '@/lib/votes';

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

async function call(path: string, body: unknown): Promise<string | null> {
  try {
    await apiJson<PollView>(path, { method: 'POST', body });
    return null;
  } catch (error) {
    return toProblem(error).code;
  }
}

export async function openVoteAction(fd: FormData): Promise<void> {
  const record = text(fd, 'record');
  const problem = await call(`/v1/records/${encodeURIComponent(record)}/polls`, {
    question: text(fd, 'question') || null, closesAt: closesAtFor(text(fd, 'days')),
  });
  goTo(problem ? votesHref({ record, problem }) : votesHref({ notice: 'vote-opened' }));
}

export async function castVoteAction(fd: FormData): Promise<void> {
  const poll = text(fd, 'poll');
  const offset = Number(text(fd, 'offset')) || 0;
  const choice = VoteChoice.safeParse(text(fd, 'do'));
  if (!choice.success) goTo(votesHref({ offset, problem: 'validation_failed' }));
  const problem = await call(`/v1/polls/${encodeURIComponent(poll)}/vote`, { choice: choice.data, reason: text(fd, 'reason') || null });
  goTo(votesHref({ offset, ...(problem ? { problem } : { notice: 'voted' }) }));
}

export async function closeVoteAction(fd: FormData): Promise<void> {
  const poll = text(fd, 'poll');
  const offset = Number(text(fd, 'offset')) || 0;
  const problem = await call(`/v1/polls/${encodeURIComponent(poll)}/close`, {});
  goTo(votesHref({ offset, ...(problem ? { problem } : { notice: 'vote-closed' }) }));
}
