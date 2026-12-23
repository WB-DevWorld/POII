// ADR-0027: issues and pull requests of chosen GitHub repositories, with their comments and reviews, through GitHub's
// REST API and a fine-grained token that can only read (Issues, Pull requests, Metadata). One source per issue or pull
// request. Read oldest change first, so a reading that stops part way goes on where it was.
import type { WorkAppSettings } from '@poii/contracts';
import {
  ConnectorAppProblem, type ConnectorAppCursor, type ConnectorAppItem, type ConnectorAppMessage, type ConnectorAppPage, type ConnectorAppPort,
  type ConnectorAppReadOptions, type ConnectorAppSession,
} from '../ports/connector-app.js';
import { ConnectorHttp, type FetchLike, type HttpAnswer } from './connector-http.js';

const API = 'https://api.github.com';
const ISSUES_PER_PAGE = 20;
const COMMENTS_PER_PAGE = 100;
/** At most this many pages of comments of one kind; the source says when there were more. */
const COMMENT_PAGES = 10;

interface User { login?: string; type?: string }
interface Issue {
  number: number; title: string; body: string | null; html_url: string; state: string; state_reason?: string | null; user: User | null;
  created_at: string; updated_at: string; closed_at: string | null; labels: Array<string | { name?: string }>;
  comments: number; pull_request?: { merged_at?: string | null };
}
interface Comment { user: User | null; body: string | null; created_at?: string; submitted_at?: string; state?: string; path?: string; line?: number | null }

const who = (user: User | null) => (user?.login ? `${user.login}${user.type === 'Bot' ? ' (bot)' : ''}` : 'someone whose account is gone');
const REVIEW_WORDS: Record<string, string> = { APPROVED: 'approved', CHANGES_REQUESTED: 'asked for changes', DISMISSED: 'review dismissed', COMMENTED: 'reviewed' };

export class GithubConnectorApp implements ConnectorAppPort {
  readonly app = 'github' as const;
  constructor(private readonly fetcher?: FetchLike) {}

  async open(settings: WorkAppSettings, secret: string): Promise<ConnectorAppSession> {
    if (settings.app !== 'github') throw new Error('Not GitHub settings');
    const session = new GithubSession(new ConnectorHttp('GitHub', this.fetcher), secret.trim(), settings.repositories);
    await session.check();
    return session;
  }
}

class GithubSession implements ConnectorAppSession {
  account = '';
  constructor(private readonly http: ConnectorHttp, private readonly token: string, readonly places: string[]) {}

  private async get(path: string, query: Record<string, string | number> = {}): Promise<HttpAnswer> {
    const answer = await this.http.send(API, path, {
      query, headers: { authorization: `Bearer ${this.token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' },
    });
    if (answer.status === 401) throw new ConnectorAppProblem('refused', 'GitHub did not accept the token. It may have expired or been revoked: make a new one and enter it here.');
    return answer;
  }

  async check(): Promise<void> {
    const me = await this.get('/user');
    if (me.status !== 200) throw new ConnectorAppProblem('refused', 'GitHub did not say whose token this is. Check that the token is complete.');
    this.account = String(me.json<User>().login ?? 'GitHub');
    for (const repository of this.places) {
      for (const [list, words] of [['issues', 'Issues'], ['pulls', 'Pull requests']] as const) {
        const answer = await this.get(`/repos/${repository}/${list}`, { per_page: 1, state: 'all' });
        // 410: the repository has issues switched off; its pull requests are still listed with them.
        if (answer.status !== 200 && !(list === 'issues' && answer.status === 410)) {
          throw new ConnectorAppProblem('refused', `The token cannot read the ${words.toLowerCase()} of ${repository}. Give it that repository, with “${words}: read-only”.`);
        }
      }
    }
  }

  async read(repository: string, cursor: ConnectorAppCursor | null, options: ConnectorAppReadOptions): Promise<ConnectorAppPage> {
    const since = typeof cursor?.since === 'string' ? cursor.since : options.readFrom.toISOString().replace(/\.\d{3}Z$/, 'Z');
    const page = typeof cursor?.page === 'number' ? cursor.page : 1;
    const answer = await this.get(`/repos/${repository}/issues`, {
      state: 'all', sort: 'updated', direction: 'asc', since, per_page: ISSUES_PER_PAGE, page,
    });
    if (answer.status === 410) return { items: [], cursor: { since, page: 1 }, more: false, leftOut: 0 };
    if (answer.status !== 200) throw new ConnectorAppProblem('refused', `The token can no longer read ${repository}.`);
    const issues = answer.json<Issue[]>();
    const items: ConnectorAppItem[] = [];
    for (const issue of issues) items.push(await this.item(repository, issue));
    const last = issues.at(-1)?.updated_at ?? since;
    const more = issues.length === ISSUES_PER_PAGE;
    // `since` includes its own second, so the last ones come once more and are found unchanged. A full page that
    // changed within one second goes on by page number instead.
    return { items, cursor: more && last === since ? { since, page: page + 1 } : { since: last, page: 1 }, more, leftOut: 0 };
  }

  private async comments(path: string): Promise<{ list: Comment[]; cut: boolean }> {
    const list: Comment[] = [];
    for (let page = 1; page <= COMMENT_PAGES; page++) {
      const answer = await this.get(path, { per_page: COMMENTS_PER_PAGE, page });
      if (answer.status === 404) return { list, cut: false }; // deleted or moved meanwhile
      if (answer.status !== 200) throw this.http.unavailable();
      const part = answer.json<Comment[]>();
      list.push(...part);
      if (part.length < COMMENTS_PER_PAGE) return { list, cut: false };
    }
    return { list, cut: true };
  }

  private async item(repository: string, issue: Issue): Promise<ConnectorAppItem> {
    const pull = issue.pull_request !== undefined;
    const at = `/repos/${repository}`;
    const read = [
      ...(issue.comments ? [await this.comments(`${at}/issues/${issue.number}/comments`)] : []),
      ...(pull ? [await this.comments(`${at}/pulls/${issue.number}/reviews`), await this.comments(`${at}/pulls/${issue.number}/comments`)] : []),
    ];
    const replies = read.flatMap(part => part.list).flatMap((comment): ConnectorAppMessage[] => {
      const review = comment.state ? REVIEW_WORDS[comment.state] ?? null : null;
      const body = comment.body?.trim() ?? '';
      // A review that only carries comments on lines has no words of its own; an approval does count without any.
      if (!body && (!review || comment.state === 'COMMENTED')) return [];
      const about = comment.path ? `On ${comment.path}${comment.line ? `, line ${comment.line}` : ''}:\n\n` : '';
      const time = comment.created_at ?? comment.submitted_at;
      return [{ speaker: `${who(comment.user)}${review ? `, ${review}` : ''}`, at: time ? new Date(time) : null, text: `${about}${body || '(no text)'}` }];
    }).sort((a, b) => (a.at?.getTime() ?? 0) - (b.at?.getTime() ?? 0));
    const labels = issue.labels.map(label => (typeof label === 'string' ? label : label.name ?? '')).filter(Boolean);
    const state = pull && issue.pull_request?.merged_at ? 'merged' : issue.state_reason && issue.state === 'closed' ? `closed (${issue.state_reason.replace(/_/g, ' ')})` : issue.state;
    return {
      key: `github:${repository.toLowerCase()}#${issue.number}`,
      kind: pull ? 'pull_request' : 'issue',
      title: `${repository} #${issue.number}: ${issue.title}`,
      url: issue.html_url,
      facts: [
        `${pull ? 'Pull request' : 'Issue'} ${issue.number} in ${repository}.`, `State: ${state}.`, `Last changed ${issue.updated_at}.`,
        ...(labels.length ? [`Labels: ${labels.join(', ')}.`] : []),
        ...(read.some(part => part.cut) ? ['It has more comments than POII reads; the rest are only on GitHub.'] : []),
      ],
      content: { messages: [{ speaker: who(issue.user), at: new Date(issue.created_at), text: issue.body?.trim() || '(no description)' }, ...replies] },
    };
  }

  async close(): Promise<void> {}
}
