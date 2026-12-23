// ADR-0027: chosen folders of a mailbox, over IMAP with TLS and an app password. One source per message, its text only;
// attachments are named, not kept. Folders are opened read-only (EXAMINE), so nothing is marked as read. The server's
// address comes from the owner, so POII looks it up itself, refuses private and local addresses, and connects to exactly
// the address it checked.
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import type { WorkAppSettings } from '@poii/contracts';
import { ImapFlow } from 'imapflow';
import PostalMime, { type Address, type Email } from 'postal-mime';
import { sha256Hex } from '../common/util.js';
import {
  ConnectorAppProblem, type ConnectorAppCursor, type ConnectorAppItem, type ConnectorAppPage, type ConnectorAppPort, type ConnectorAppReadOptions,
  type ConnectorAppSession,
} from '../ports/connector-app.js';

const IMAP_TLS_PORT = 993;
const MESSAGES_PER_PAGE = 20;
/** The start of a message that is read. Text comes before attachments, so a cut only loses attachments. */
const MAX_MESSAGE_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 30_000;

/** What the adapter needs of an IMAP connection; tests hand in their own. */
export interface Mailbox {
  open(folder: string): Promise<{ validity: string }>;
  /** UIDs above `after`, received since `since`, ascending. */
  uids(after: number, since: Date): Promise<number[]>;
  fetch(uid: number): Promise<{ raw: Uint8Array; receivedAt: Date | null } | null>;
  close(): Promise<void>;
}
export type MailboxConnector = (settings: Extract<WorkAppSettings, { app: 'email' }>, password: string) => Promise<Mailbox>;

export class EmailConnectorApp implements ConnectorAppPort {
  readonly app = 'email' as const;
  constructor(private readonly connect: MailboxConnector = connectImap) {}

  async open(settings: WorkAppSettings, secret: string): Promise<ConnectorAppSession> {
    if (settings.app !== 'email') throw new Error('Not e-mail settings');
    // Google shows an app password in groups of four; the spaces are not part of it.
    const password = /^[a-z]{4}( [a-z]{4}){3}$/.test(secret.trim()) ? secret.replace(/\s/g, '') : secret;
    const mailbox = await this.connect(settings, password);
    try {
      for (const folder of settings.folders) await mailbox.open(folder);
    } catch (error) {
      await mailbox.close();
      throw error;
    }
    return new EmailSession(mailbox, settings);
  }
}

class EmailSession implements ConnectorAppSession {
  readonly account: string;
  readonly places: string[];
  constructor(private readonly mailbox: Mailbox, settings: Extract<WorkAppSettings, { app: 'email' }>) {
    this.account = settings.user;
    this.places = settings.folders;
  }

  async read(folder: string, cursor: ConnectorAppCursor | null, options: ConnectorAppReadOptions): Promise<ConnectorAppPage> {
    const { validity } = await this.mailbox.open(folder);
    // Another UIDVALIDITY means the server numbered the folder anew: read it again; messages already held are unchanged.
    const after = cursor?.validity === validity && typeof cursor.uid === 'number' ? cursor.uid : 0;
    const waiting = await this.mailbox.uids(after, options.readFrom);
    const now = waiting.slice(0, MESSAGES_PER_PAGE);
    const items: ConnectorAppItem[] = [];
    let leftOut = 0;
    for (const uid of now) {
      const message = await this.mailbox.fetch(uid);
      if (!message) continue; // deleted meanwhile
      const item = await emailItem(this.account, folder, message.raw, message.receivedAt).catch(() => null);
      if (item) items.push(item);
      else leftOut++;
    }
    return { items, cursor: { validity, uid: now.at(-1) ?? after }, more: waiting.length > now.length, leftOut };
  }

  close(): Promise<void> {
    return this.mailbox.close();
  }
}

const people = (list: Address[] | undefined): string => (list ?? []).flatMap(a => ('group' in a && a.group ? a.group : [a]))
  .map(a => (a.name && a.address && a.name !== a.address ? `${a.name} <${a.address}>` : a.address || a.name || '')).filter(Boolean).join(', ');

/** One message as an item, or null when it holds no text. */
export async function emailItem(account: string, folder: string, raw: Uint8Array, receivedAt: Date | null): Promise<ConnectorAppItem | null> {
  const mail: Email = await PostalMime.parse(raw, { maxNestingDepth: 50 });
  const text = (mail.text ?? '').trim() || (mail.html ? await htmlAsText(mail.html) : '');
  if (!text) return null;
  const written = mail.date ? new Date(mail.date) : null;
  const at = written && !Number.isNaN(written.getTime()) ? written : receivedAt;
  const from = people(mail.from ? [mail.from] : []) || 'unknown sender';
  const files = mail.attachments.filter(a => a.disposition !== 'inline').map(a => a.filename || 'a file');
  // Anyone can write any Message-ID into an e-mail, so the text is part of the key: a message can never pass as a newer
  // version of another one.
  const id = sha256Hex(JSON.stringify([mail.messageId ?? '', from, at?.toISOString() ?? '', mail.subject ?? '', text]));
  return {
    key: `email:${account.toLowerCase()}:${id}`, kind: 'email', title: mail.subject?.trim() || '(no subject)', url: null,
    facts: [
      `E-mail in the folder ${folder} of ${account}.`, `From: ${from}. This is what the e-mail says; POII does not check who sent it.`,
      ...(people(mail.to) ? [`To: ${people(mail.to)}.`] : []), ...(people(mail.cc) ? [`Copy to: ${people(mail.cc)}.`] : []),
      ...(files.length ? [`Attached, not kept by POII: ${files.join(', ')}.`] : []),
    ],
    content: { messages: [{ speaker: from, at, text }] },
  };
}

/**
 * An HTML-only message in plain text. postal-mime turns HTML into text itself where it joins an HTML part to a plain
 * one, so the HTML is handed back to it that way, after a plain part holding only a full stop, which is taken off again.
 */
async function htmlAsText(html: string): Promise<string> {
  const joined = [
    'Content-Type: multipart/mixed; boundary=poii', '', '--poii', 'Content-Type: text/plain', '', '.', '--poii', 'Content-Type: text/html; charset=utf-8',
    'Content-Transfer-Encoding: base64', '', Buffer.from(html, 'utf8').toString('base64'), '--poii--', '',
  ].join('\r\n');
  return ((await PostalMime.parse(joined, { maxNestingDepth: 5 })).text ?? '').replace(/^\.\s*/, '').trim();
}

const PRIVATE = (() => {
  const list = new BlockList();
  for (const [network, bits] of [
    ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
    ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
  ] as const) list.addSubnet(network, bits, 'ipv4');
  return list;
})();
const GLOBAL_V6 = (() => {
  const list = new BlockList();
  list.addSubnet('2000::', 3, 'ipv6');
  return list;
})();
/** Ranges inside 2000::/3 that carry another address or are for documentation. */
const SPECIAL_V6 = (() => {
  const list = new BlockList();
  for (const [network, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as const) list.addSubnet(network, bits, 'ipv6');
  return list;
})();

export function isPublicAddress(address: string): boolean {
  const kind = isIP(address);
  if (kind === 4) return !PRIVATE.check(address, 'ipv4');
  return kind === 6 && GLOBAL_V6.check(address, 'ipv6') && !SPECIAL_V6.check(address, 'ipv6');
}

const unavailable = () => new ConnectorAppProblem('unavailable', 'The mail server could not be reached or did not answer as expected. POII tries again later.');

/** IMAP over TLS on port 993, certificate checked against the name the owner gave. */
export const connectImap: MailboxConnector = async (settings, password) => {
  const found = await lookup(settings.host, { all: true }).catch(() => []);
  if (!found.length) throw new ConnectorAppProblem('unavailable', `The mail server ${settings.host} was not found. Check its name.`);
  if (!found.every(a => isPublicAddress(a.address))) throw new ConnectorAppProblem('refused', `${settings.host} is not a public mail server, so POII does not connect to it.`);
  return openImap((found.find(a => a.family === 4) ?? found[0]!).address, settings, password);
};

/** Signs in at `address`, which connectImap has checked. */
export async function openImap(address: string, settings: Parameters<MailboxConnector>[0], password: string): Promise<Mailbox> {
  const client = new ImapFlow({
    host: address, servername: settings.host, port: IMAP_TLS_PORT, secure: true, auth: { user: settings.user, pass: password },
    logger: false, disableAutoIdle: true, connectionTimeout: TIMEOUT_MS, greetingTimeout: TIMEOUT_MS, socketTimeout: 2 * TIMEOUT_MS,
    clientInfo: { name: 'POII' },
  });
  // A connection that breaks between two commands emits this; the next command then fails and is handled there.
  client.on('error', () => undefined);
  try {
    await client.connect();
  } catch (error) {
    client.close();
    if ((error as { authenticationFailed?: boolean }).authenticationFailed) {
      throw new ConnectorAppProblem('refused', 'The mail server did not accept the user name and password. Most providers need an app password made for POII, not the usual one.');
    }
    throw unavailable();
  }
  const attempt = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      throw error instanceof ConnectorAppProblem ? error : unavailable();
    }
  };
  return {
    open: folder => attempt(async () => {
      try {
        return { validity: String((await client.mailboxOpen(folder, { readOnly: true })).uidValidity) };
      } catch (error) {
        if (client.usable) throw new ConnectorAppProblem('refused', `The mailbox has no folder “${folder}” that POII can open. Check its name; in Gmail a label is a folder.`);
        throw error;
      }
    }),
    uids: (after, since) => attempt(async () => {
      const list = await client.search({ uid: `${after + 1}:*`, since }, { uid: true });
      // `n:*` always names the last message, even below n.
      return (list || []).filter(uid => uid > after).sort((a, b) => a - b);
    }),
    fetch: uid => attempt(async () => {
      const message = await client.fetchOne(String(uid), { source: { maxLength: MAX_MESSAGE_BYTES }, internalDate: true }, { uid: true });
      if (!message || !message.source) return null;
      return { raw: message.source, receivedAt: message.internalDate ? new Date(message.internalDate) : null };
    }),
    close: async () => {
      await Promise.race([client.logout().catch(() => undefined), new Promise(resolve => setTimeout(resolve, 3_000).unref())]);
      client.close();
    },
  };
}
