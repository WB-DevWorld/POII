// ADR-0027: chosen Slack channels, through a Slack app the owner makes for their own workspace and a bot token that can
// only read. One source per channel and day (UTC), and one per thread. A day is read once it is over, so it does not
// become a new revision every hour; when a person asks, today is read as well. Threads that began in the last
// THREAD_DAYS are looked at again on every reading, because Slack's history does not list new replies by themselves.
import type { WorkAppSettings } from '@poii/contracts';
import {
  ConnectorAppProblem, type ConnectorAppCursor, type ConnectorAppItem, type ConnectorAppMessage, type ConnectorAppPage, type ConnectorAppPort,
  type ConnectorAppReadOptions, type ConnectorAppSession,
} from '../ports/connector-app.js';
import { ConnectorHttp, type FetchLike } from './connector-http.js';

const API = 'https://slack.com';
const DAY_MS = 86_400_000;
/** Days read in one page. */
const WINDOW_DAYS = 7;
const THREAD_DAYS = 14;
const PER_CALL = 200;
/** People looked up at most: 25 pages of 200. */
const PEOPLE_PAGES = 25;
/** Joining, leaving and renaming a channel say nothing anyone decided. */
const NOTICES = new Set(['channel_join', 'channel_leave', 'channel_topic', 'channel_purpose', 'channel_name', 'channel_archive', 'channel_unarchive',
  'group_join', 'group_leave', 'group_topic', 'group_purpose', 'group_name', 'bot_add', 'bot_remove']);

interface Reply { ok: boolean; error?: string; response_metadata?: { next_cursor?: string } }
interface Message {
  type?: string; subtype?: string; ts: string; thread_ts?: string; user?: string; username?: string; text?: string; reply_count?: number; latest_reply?: string;
  bot_profile?: { name?: string }; files?: Array<{ name?: string; title?: string }>; attachments?: Array<{ fallback?: string; text?: string }>;
}
interface Member { id: string; name?: string; real_name?: string; profile?: { display_name?: string; real_name?: string } }

const REFUSALS = new Set(['invalid_auth', 'not_authed', 'token_revoked', 'token_expired', 'account_inactive', 'missing_scope', 'not_allowed_token_type',
  'channel_not_found', 'not_in_channel', 'access_denied', 'no_permission', 'team_access_not_granted', 'is_archived']);
const slackTime = (ms: number) => (ms / 1000).toFixed(6);
const dayOf = (ts: string) => new Date(Number(ts) * 1000).toISOString().slice(0, 10);
const dayStart = (ms: number) => Math.floor(ms / DAY_MS) * DAY_MS;

export class SlackConnectorApp implements ConnectorAppPort {
  readonly app = 'slack' as const;
  constructor(private readonly fetcher?: FetchLike) {}

  async open(settings: WorkAppSettings, secret: string): Promise<ConnectorAppSession> {
    if (settings.app !== 'slack') throw new Error('Not Slack settings');
    const session = new SlackSession(new ConnectorHttp('Slack', this.fetcher), secret.trim(), settings.channels);
    await session.check();
    return session;
  }
}

class SlackSession implements ConnectorAppSession {
  account = '';
  private address = '';
  private team = '';
  private readonly channels = new Map<string, string>();
  private people: Map<string, string> | null = null;

  constructor(private readonly http: ConnectorHttp, private readonly token: string, readonly places: string[]) {}

  private async call<T>(method: string, query: Record<string, string | number | boolean | undefined>, doing: string): Promise<T & Reply> {
    const answer = await this.http.send(API, `/api/${method}`, { query, headers: { authorization: `Bearer ${this.token}` } });
    const body = answer.json<T & Reply>();
    if (body.ok) return body;
    const code = typeof body.error === 'string' && /^[a-z_]{1,60}$/.test(body.error) ? body.error : 'unknown_error';
    if (code === 'ratelimited') throw new ConnectorAppProblem('busy', 'Slack asked POII to wait before reading more.', new Date(Date.now() + 60_000));
    if (REFUSALS.has(code)) throw new ConnectorAppProblem('refused', `Slack did not let POII ${doing} (${code}). ${this.advice(code)}`);
    throw this.http.unavailable(`answered with an error (${code})`);
  }

  private advice(code: string): string {
    if (code === 'not_in_channel' || code === 'channel_not_found') return 'Invite the POII app to the channel in Slack, and check the channel’s ID.';
    if (code === 'missing_scope') return 'Add the missing permission to the Slack app and install it again.';
    return 'Check the bot token; it may have been revoked.';
  }

  async check(): Promise<void> {
    const me = await this.call<{ url?: string; team?: string; team_id?: string; user?: string }>('auth.test', {}, 'sign in');
    this.team = me.team_id ?? 'team';
    this.account = `${me.user ?? 'app'} in ${me.team ?? 'Slack'}`;
    this.address = me.url && /^https:\/\/[a-z0-9.-]+\.slack\.com\/$/.test(me.url) ? me.url : '';
    for (const id of this.places) {
      const { channel } = await this.call<{ channel: { name?: string; is_member?: boolean } }>('conversations.info', { channel: id }, `open the channel ${id}`);
      if (channel.is_member === false) throw new ConnectorAppProblem('refused', `The POII app is not in #${channel.name ?? id}. Invite it there in Slack.`);
      this.channels.set(id, channel.name ?? id);
    }
  }

  async read(channel: string, cursor: ConnectorAppCursor | null, options: ConnectorAppReadOptions): Promise<ConnectorAppPage> {
    const today = dayStart(options.now.getTime());
    const end = options.byPerson ? options.now.getTime() : today;
    const from = typeof cursor?.day === 'string' ? Date.parse(cursor.day) : dayStart(options.readFrom.getTime());
    const threads = { ...(cursor?.threads as Record<string, string> | undefined) };
    if (from >= end) return { items: [], cursor: cursor ?? { day: new Date(from).toISOString(), threads }, more: false, leftOut: 0 };
    const until = Math.min(from + WINDOW_DAYS * DAY_MS, end);
    const messages = await this.history(channel, from, until);
    const items: ConnectorAppItem[] = [];
    const days = new Map<string, Message[]>();
    for (const message of messages) {
      const day = dayOf(message.ts);
      days.set(day, [...(days.get(day) ?? []), message]);
    }
    for (const [day, list] of days) items.push(await this.dayItem(channel, day, list));
    for (const message of messages) {
      if (!message.reply_count || (message.thread_ts !== undefined && message.thread_ts !== message.ts)) continue;
      const latest = message.latest_reply ?? String(message.reply_count);
      if (threads[message.ts] === latest) continue;
      items.push(await this.threadItem(channel, message.ts));
      threads[message.ts] = latest;
    }
    if (until < end) return { items, cursor: { day: new Date(until).toISOString(), threads }, more: true, leftOut: 0 };
    // Caught up: next time starts THREAD_DAYS back, to find new replies. Days found there again are unchanged.
    const next = Math.max(today - THREAD_DAYS * DAY_MS, dayStart(options.readFrom.getTime()));
    const kept = Object.fromEntries(Object.entries(threads).filter(([ts]) => Number(ts) * 1000 >= next));
    return { items, cursor: { day: new Date(next).toISOString(), threads: kept }, more: false, leftOut: 0 };
  }

  /** Every message of the channel in [from, until), oldest first, without joins and the like. */
  private async history(channel: string, from: number, until: number): Promise<Message[]> {
    const out: Message[] = [];
    let cursor: string | undefined;
    do {
      const page: { messages: Message[] } & Reply = await this.call<{ messages: Message[] }>('conversations.history', {
        channel, oldest: slackTime(from), latest: slackTime(until), inclusive: true, limit: PER_CALL, cursor,
      }, `read #${this.channels.get(channel) ?? channel}`);
      out.push(...page.messages);
      cursor = page.response_metadata?.next_cursor || undefined;
    } while (cursor);
    return out.filter(m => Number(m.ts) * 1000 < until && !NOTICES.has(m.subtype ?? '')).sort((a, b) => Number(a.ts) - Number(b.ts));
  }

  private async dayItem(channel: string, day: string, list: Message[]): Promise<ConnectorAppItem> {
    const name = this.channels.get(channel) ?? channel;
    return {
      key: `slack:${this.team}:${channel}:day:${day}`, kind: 'channel_day', title: `#${name}, ${day}`, url: this.address ? `${this.address}archives/${channel}` : null,
      facts: [`Slack channel #${name}, messages of ${day} (UTC).`, 'Replies in threads are kept as sources of their own.'],
      content: { messages: await this.words(list) },
    };
  }

  private async threadItem(channel: string, ts: string): Promise<ConnectorAppItem> {
    const list: Message[] = [];
    let cursor: string | undefined;
    do {
      const page: { messages: Message[] } & Reply = await this.call<{ messages: Message[] }>('conversations.replies', { channel, ts, limit: PER_CALL, cursor },
        `read a thread in #${this.channels.get(channel) ?? channel}`);
      list.push(...page.messages);
      cursor = page.response_metadata?.next_cursor || undefined;
    } while (cursor);
    const name = this.channels.get(channel) ?? channel;
    const messages = await this.words([...new Map(list.map(m => [m.ts, m])).values()].sort((a, b) => Number(a.ts) - Number(b.ts)));
    const first = messages[0]?.text.replace(/\s+/g, ' ').trim().slice(0, 80) ?? '';
    return {
      key: `slack:${this.team}:${channel}:thread:${ts}`, kind: 'thread', title: `#${name}, thread of ${dayOf(ts)}: ${first}`,
      url: this.address ? `${this.address}archives/${channel}/p${ts.replace('.', '')}` : null,
      facts: [`A thread in the Slack channel #${name}.`], content: { messages },
    };
  }

  private async words(list: Message[]): Promise<ConnectorAppMessage[]> {
    const people = await this.names();
    return list.map(message => {
      const files = (message.files ?? []).map(file => file.name ?? file.title ?? 'a file');
      const text = plainSlackText(message.text ?? '', people, this.channels)
        || (message.attachments ?? []).map(a => plainSlackText(a.text ?? a.fallback ?? '', people, this.channels)).filter(Boolean).join('\n');
      const bot = message.bot_profile?.name ?? message.username;
      return {
        speaker: (message.user && people.get(message.user)) || (bot ? `${bot} (app)` : message.user ?? 'someone'),
        at: new Date(Number(message.ts) * 1000),
        text: [text, files.length ? `(With ${files.join(', ')}; files stay in Slack.)` : ''].filter(Boolean).join('\n\n') || '(no text)',
      };
    });
  }

  private async names(): Promise<Map<string, string>> {
    if (this.people) return this.people;
    const people = new Map<string, string>();
    let cursor: string | undefined;
    for (let page = 0; page < PEOPLE_PAGES; page++) {
      const reply: { members: Member[] } & Reply = await this.call<{ members: Member[] }>('users.list', { limit: PER_CALL, cursor }, 'read who wrote the messages');
      for (const m of reply.members) people.set(m.id, m.profile?.display_name || m.profile?.real_name || m.real_name || m.name || m.id);
      cursor = reply.response_metadata?.next_cursor || undefined;
      if (!cursor) break;
    }
    this.people = people;
    return people;
  }

  async close(): Promise<void> {}
}

/** Slack's message markup in plain words: names for ids, addresses as written, `&amp;` and its two siblings decoded. */
export function plainSlackText(text: string, people: ReadonlyMap<string, string>, channels: ReadonlyMap<string, string>): string {
  return text.replace(/<([^<>\n]+)>/g, (_all, inner: string) => {
    const bar = inner.indexOf('|');
    const target = bar === -1 ? inner : inner.slice(0, bar);
    const label = bar === -1 ? '' : inner.slice(bar + 1);
    if (target.startsWith('@')) return `@${people.get(target.slice(1)) ?? (label || target.slice(1))}`;
    if (target.startsWith('#')) return `#${label || channels.get(target.slice(1)) || target.slice(1)}`;
    if (target.startsWith('!')) return label || `@${target.slice(1).split('^')[0]}`;
    const address = target.replace(/^mailto:/, '');
    return label && label !== address ? `${label} (${address})` : address;
  }).replace(/&(lt|gt|amp);/g, (_all, name: string) => ({ lt: '<', gt: '>', amp: '&' })[name]!).trim();
}
