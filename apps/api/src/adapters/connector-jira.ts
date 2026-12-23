// ADR-0027: issues of chosen Jira Cloud projects, with their comments, through Jira's REST API v2 (whose texts are
// plain, not a document tree) and an API token. One source per issue. A token without scopes works on the site's own
// address, a token with scopes only through api.atlassian.com, so the first answer decides which is used.
import type { WorkAppSettings } from '@poii/contracts';
import {
  ConnectorAppProblem, type ConnectorAppCursor, type ConnectorAppItem, type ConnectorAppPage, type ConnectorAppPort, type ConnectorAppReadOptions,
  type ConnectorAppSession,
} from '../ports/connector-app.js';
import { ConnectorHttp, type FetchLike, type HttpAnswer } from './connector-http.js';

const GATEWAY = 'https://api.atlassian.com';
const ISSUES_PER_PAGE = 25;
const COMMENTS_PER_PAGE = 100;
const COMMENT_PAGES = 10;
const FIELDS = 'summary,description,status,issuetype,priority,labels,assignee,reporter,created,updated,resolution,comment';

interface Named { name?: string }
interface Person { displayName?: string }
interface Comment { author?: Person | null; body?: string | null; created?: string }
interface Issue {
  key: string;
  fields: {
    summary?: string | null; description?: string | null; status?: Named | null; issuetype?: Named | null; priority?: Named | null; labels?: string[];
    assignee?: Person | null; reporter?: Person | null; created?: string; updated?: string; resolution?: Named | null; comment?: { comments?: Comment[]; total?: number };
  };
}

export class JiraConnectorApp implements ConnectorAppPort {
  readonly app = 'jira' as const;
  constructor(private readonly fetcher?: FetchLike) {}

  async open(settings: WorkAppSettings, secret: string): Promise<ConnectorAppSession> {
    if (settings.app !== 'jira') throw new Error('Not Jira settings');
    const session = new JiraSession(new ConnectorHttp('Jira', this.fetcher), settings, secret.trim());
    await session.check();
    return session;
  }
}

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
const date = (value: string | undefined) => {
  // Jira writes the zone as +0000, which not every reader of dates accepts.
  const at = value ? new Date(value.replace(/([+-]\d{2})(\d{2})$/, '$1:$2')) : null;
  return at && !Number.isNaN(at.getTime()) ? at : null;
};

class JiraSession implements ConnectorAppSession {
  readonly account: string;
  readonly places: string[];
  private readonly site: string;
  private base: string;
  private prefix = '';

  constructor(private readonly http: ConnectorHttp, private readonly settings: Extract<WorkAppSettings, { app: 'jira' }>, private readonly token: string) {
    this.places = settings.projects;
    this.site = `https://${settings.site}.atlassian.net`;
    this.base = this.site;
    this.account = `${settings.email} at ${settings.site}.atlassian.net`;
  }

  private get(path: string, query: Record<string, string | number> = {}): Promise<HttpAnswer> {
    const key = Buffer.from(`${this.settings.email}:${this.token}`).toString('base64');
    return this.http.send(this.base, `${this.prefix}/rest/api/2${path}`, { query, headers: { authorization: `Basic ${key}`, accept: 'application/json' } });
  }

  /**
   * The projects the token can see. Jira answers a search with a refused token as if nobody had signed in, with an
   * empty list and no error, so every reading asks for the projects by name first.
   */
  private async visible(): Promise<Set<string> | null> {
    const seen = new Set<string>();
    for (const project of this.places) {
      const answer = await this.get(`/project/${encodeURIComponent(project)}`);
      if (answer.status === 401 || answer.status === 403) return null;
      if (answer.status === 200) seen.add(project);
    }
    return seen;
  }

  async check(): Promise<void> {
    let seen = await this.visible();
    if (seen === null || seen.size === 0) {
      const tenant = await this.http.send(this.site, '/_edge/tenant_info');
      const cloudId = tenant.status === 200 ? tenant.json<{ cloudId?: unknown }>().cloudId : null;
      if (typeof cloudId !== 'string' || !/^[0-9a-f-]{36}$/i.test(cloudId)) {
        throw new ConnectorAppProblem('refused', `There is no Jira site at ${this.settings.site}.atlassian.net that POII can read.`);
      }
      this.base = GATEWAY;
      this.prefix = `/ex/jira/${cloudId}`;
      seen = await this.visible();
    }
    if (seen === null) throw new ConnectorAppProblem('refused', 'Jira did not accept the e-mail address and API token. The token may have expired: make a new one and enter it here.');
    const missing = this.places.filter(project => !seen.has(project));
    if (missing.length) throw new ConnectorAppProblem('refused', `The token cannot see ${missing.join(', ')}. Check the project key, the token, and that its person may browse the project.`);
  }

  async read(project: string, cursor: ConnectorAppCursor | null, options: ConnectorAppReadOptions): Promise<ConnectorAppPage> {
    let state = this.state(project, cursor, options);
    let answer = await this.search(state);
    if (answer.status === 400 && state.token) {
      // The place in the list ran out (after 7 days): search again from the same change on.
      state = this.state(project, { since: state.since }, options);
      answer = await this.search(state);
    }
    if (answer.status !== 200) throw this.http.unavailable('did not answer the search');
    const found = answer.json<{ issues?: Issue[]; nextPageToken?: string | null; isLast?: boolean }>();
    const items: ConnectorAppItem[] = [];
    for (const issue of found.issues ?? []) items.push(await this.item(project, issue));
    const token = found.isLast === true ? null : found.nextPageToken;
    return token
      ? { items, cursor: { since: state.since, started: state.started, jql: state.jql, token }, more: true, leftOut: 0 }
      : { items, cursor: { since: state.started }, more: false, leftOut: 0 };
  }

  private state(project: string, cursor: ConnectorAppCursor | null, options: ConnectorAppReadOptions) {
    const since = typeof cursor?.since === 'string' ? cursor.since : options.readFrom.toISOString();
    if (typeof cursor?.token === 'string' && typeof cursor.jql === 'string' && typeof cursor.started === 'string') {
      return { since, started: cursor.started, jql: cursor.jql, token: cursor.token };
    }
    // Minutes back from now: a date in JQL would be read in the time zone of the token's person. Two more, for clocks.
    const minutes = Math.max(1, Math.ceil((options.now.getTime() - Date.parse(since)) / 60_000) + 2);
    return { since, started: options.now.toISOString(), jql: `project = "${project}" AND updated >= "-${minutes}m" ORDER BY updated ASC`, token: null };
  }

  private search(state: { jql: string; token: string | null }): Promise<HttpAnswer> {
    return this.get('/search/jql', { jql: state.jql, fields: FIELDS, maxResults: ISSUES_PER_PAGE, ...(state.token ? { nextPageToken: state.token } : {}) });
  }

  private async item(project: string, issue: Issue): Promise<ConnectorAppItem> {
    const f = issue.fields;
    let comments = f.comment?.comments ?? [];
    let cut = false;
    if ((f.comment?.total ?? comments.length) > comments.length) {
      comments = [];
      for (let page = 0; ; page++) {
        if (page === COMMENT_PAGES) { cut = true; break; }
        const answer = await this.get(`/issue/${encodeURIComponent(issue.key)}/comment`, { startAt: page * COMMENTS_PER_PAGE, maxResults: COMMENTS_PER_PAGE, orderBy: 'created' });
        if (answer.status !== 200) throw this.http.unavailable('did not answer with the comments');
        const part = answer.json<{ comments?: Comment[] }>().comments ?? [];
        comments.push(...part);
        if (part.length < COMMENTS_PER_PAGE) break;
      }
    }
    const facts = [
      ['Type', f.issuetype?.name], ['State', f.status?.name], ['Resolution', f.resolution?.name], ['Priority', f.priority?.name],
      ['Assigned to', f.assignee?.displayName], ['Labels', f.labels?.join(', ')],
    ].filter(([, value]) => value).map(([name, value]) => `${name}: ${value}.`);
    return {
      key: `jira:${this.settings.site}:${issue.key}`, kind: 'issue', title: `${issue.key}: ${text(f.summary) || '(no summary)'}`, url: `${this.site}/browse/${issue.key}`,
      facts: [`Jira issue ${issue.key} in the project ${project}.`, ...facts, ...(date(f.updated) ? [`Last changed ${date(f.updated)!.toISOString()}.`] : []), ...(cut ? ['It has more comments than POII reads; the rest are only in Jira.'] : [])],
      content: {
        messages: [
          { speaker: f.reporter?.displayName ?? 'someone', at: date(f.created), text: text(f.description) || '(no description)' },
          ...comments.map(c => ({ speaker: c.author?.displayName ?? 'someone', at: date(c.created), text: text(c.body) || '(no text)' })),
        ],
      },
    };
  }

  async close(): Promise<void> {}
}
