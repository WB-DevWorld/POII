// ADR-0015 target "Big import" (500 conversations, about 300 MB, without exceeding 1 GB of API memory): writes a
// made-up chat archive in the shape a person downloads from ChatGPT or Claude, for ops/big-import.ts to send through
// the real upload and import path. Never runs in CI at size; docs/runbooks/big-import.md.
//
//   pnpm --filter @poii/api synthetic:archive --out <file.zip> [--conversations 500] [--mb 300] [--seed poii]
//     [--kind chatgpt|claude] [--store]
//   node dist/ops/synthetic-archive.js … (in the API image)
//
// The conversations come from synthetic-text.ts (syntheticConversation): ordinary and invented words, topics, code
// names, code blocks; nothing real, no names, no addresses, no "@". `--mb` sets the size of conversations.json, the
// part POII reads, in millions of bytes; the sizes follow the same log-normal spread as the synthetic workspace (many
// short conversations, a few very long ones). The archive is a ZIP as the services ship it: conversations.json
// deflated (`--store` keeps it uncompressed, so the upload is as large as the JSON) beside the files POII lists as not
// read. A ChatGPT archive puts each conversation's messages in a `mapping` tree with a hidden system message and, now
// and then, an older reply on another branch; a Claude archive lists `chat_messages` with `text` and `content` both
// holding the text, as Claude's own export does, and a projects.json. Everything is written as a stream: one
// conversation is in memory at a time.
//
// The same options give the same conversations.json, byte for byte, and on the same Node.js the same ZIP.
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { open, type FileHandle } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { crc32, createDeflateRaw } from 'node:zlib';
import type { ParsedConversation } from '../domain/conversation-import/index.js';
import { planSizes, seededRng, seededUuid, syntheticConversation, type SyntheticBranch, type SyntheticPlan } from './synthetic-text.js';

export type ArchiveKind = 'chatgpt' | 'claude';

export interface ArchiveOptions {
  conversations: number;
  /** Size of conversations.json in millions of bytes (about). */
  mb: number;
  seed: string;
  kind: ArchiveKind;
  /** Store conversations.json uncompressed instead of deflating it. */
  store?: boolean;
}

export interface ArchiveResult {
  kind: ArchiveKind;
  seed: string;
  conversations: number;
  messages: number;
  /** Conversations sitting in an export project, and how many projects. */
  inProjects: number;
  projects: number;
  /** Conversations that carry an older reply on another branch (ChatGPT only). */
  branches: number;
  /** The archive as written. */
  bytes: number;
  sha256: string;
  /** conversations.json alone, uncompressed. */
  jsonBytes: number;
  jsonSha256: string;
  /** The largest conversation, as it stands in conversations.json. */
  largestJsonBytes: number;
  ms: number;
}

/**
 * conversations.json bytes per character of the importer's rendering, measured on this generator: a ChatGPT node adds
 * about 600 bytes of ids and metadata to each message; Claude's export holds each text twice.
 */
const JSON_PER_RENDERED: Record<ArchiveKind, number> = { chatgpt: 1.33, claude: 2.1 };
const PROJECTS = 3;
/** A fixed time for every entry of the ZIP (2026-01-01 00:00), so the archive does not depend on the clock. */
const DOS_TIME = 0;
const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;
const MAX_ZIP_BYTES = 0xffff_fff0; // no ZIP64

const seconds = (iso: string | null) => (iso ? Date.parse(iso) / 1000 : null);

/** A project id as the service writes it: ChatGPT "g-p-" and 32 hex digits, Claude a UUID. */
function projectIds(seed: string, kind: ArchiveKind): string[] {
  const rand = seededRng(`${seed}:archive:projects`);
  return Array.from({ length: PROJECTS }, () => {
    const uuid = seededUuid(rand, 4);
    return kind === 'chatgpt' ? `g-p-${uuid.replace(/-/g, '')}` : uuid;
  });
}

/** One conversation as ChatGPT's conversations.json holds it. */
function chatgptConversation(c: ParsedConversation, branch: SyntheticBranch | null, projectId: string | null): Record<string, unknown> {
  const root = `client-created-root-${c.id.slice(0, 8)}`;
  const system = `system-${c.id.slice(0, 8)}`;
  const mapping: Record<string, Record<string, unknown>> = {
    [root]: { id: root, message: null, parent: null, children: [system] },
    [system]: {
      id: system,
      message: {
        id: system, author: { role: 'system', name: null, metadata: {} }, create_time: null, update_time: null,
        content: { content_type: 'text', parts: [''] }, status: 'finished_successfully', end_turn: true, weight: 0,
        metadata: { is_visually_hidden_from_conversation: true }, recipient: 'all', channel: null,
      },
      parent: root,
      children: [],
    },
  };
  const node = (id: string, role: 'user' | 'assistant', createdAt: string | null, text: string, parent: string) => ({
    id,
    message: {
      id, author: { role, name: null, metadata: {} }, create_time: seconds(createdAt), update_time: null,
      content: { content_type: 'text', parts: [text] }, status: 'finished_successfully', end_turn: role === 'assistant' ? true : null,
      weight: 1, metadata: role === 'assistant' ? { model_slug: 'synthetic-model', finish_details: { type: 'stop' } } : {}, recipient: 'all', channel: null,
    },
    parent,
    children: [] as string[],
  });
  let parent = system;
  for (const m of c.messages) {
    const id = m.messageId!;
    if (branch && branch.replaces === m.index) {
      // The first answer stays on its own branch; the one asked for again is current.
      mapping[branch.messageId] = node(branch.messageId, 'assistant', m.createdAt, branch.text, parent);
      (mapping[parent]!.children as string[]).push(branch.messageId);
    }
    mapping[id] = node(id, m.role, m.createdAt, m.text, parent);
    (mapping[parent]!.children as string[]).push(id);
    parent = id;
  }
  return {
    title: c.title, create_time: seconds(c.createdAt), update_time: seconds(c.updatedAt), mapping, moderation_results: [], current_node: parent,
    plugin_ids: null, conversation_id: c.id, conversation_template_id: projectId, gizmo_id: projectId,
    is_archived: false, safe_urls: [], default_model_slug: 'synthetic-model', id: c.id,
  };
}

/** One conversation as Claude's conversations.json holds it. */
function claudeConversation(c: ParsedConversation, projectId: string | null, account: string): Record<string, unknown> {
  return {
    uuid: c.id, name: c.title, summary: '', created_at: c.createdAt, updated_at: c.updatedAt, account: { uuid: account },
    ...(projectId ? { project_uuid: projectId } : {}),
    chat_messages: c.messages.map(m => ({
      uuid: m.messageId, text: m.text,
      content: [{ start_timestamp: m.createdAt, stop_timestamp: m.createdAt, type: 'text', text: m.text, citations: [] }],
      sender: m.role === 'user' ? 'human' : 'assistant', created_at: m.createdAt, updated_at: m.createdAt, attachments: [], files: [],
    })),
  };
}

/** Writes a ZIP one entry at a time; an entry's bytes may come from a stream. Sizes follow in a data descriptor. */
class ZipStream {
  private offset = 0;
  private readonly central: Buffer[] = [];
  private count = 0;
  private readonly hash = createHash('sha256');

  constructor(private readonly file: FileHandle) {}

  private async write(bytes: Buffer): Promise<void> {
    if (this.offset + bytes.length > MAX_ZIP_BYTES) throw new Error('The archive would pass 4 GB; ask for a smaller --mb');
    this.hash.update(bytes);
    this.offset += bytes.length;
    await this.file.write(bytes);
  }

  /** Adds an entry from `chunks`, deflated or stored. Returns the uncompressed size. */
  async add(name: string, chunks: AsyncIterable<Buffer> | Iterable<Buffer>, deflate: boolean): Promise<number> {
    const nameBytes = Buffer.from(name, 'utf8');
    const flags = 0x0808; // sizes in a data descriptor; UTF-8 name
    const method = deflate ? 8 : 0;
    const start = this.offset;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt16LE(nameBytes.length, 26);
    await this.write(Buffer.concat([local, nameBytes]));
    let crc = 0;
    let size = 0;
    let compressed = 0;
    if (deflate) {
      const deflater = createDeflateRaw({ level: 6 });
      const pump = (async () => {
        for await (const out of deflater) {
          compressed += (out as Buffer).length;
          await this.write(out as Buffer);
        }
      })();
      for await (const chunk of chunks) {
        crc = crc32(chunk, crc);
        size += chunk.length;
        if (!deflater.write(chunk)) await once(deflater, 'drain');
      }
      deflater.end();
      await pump;
    } else {
      for await (const chunk of chunks) {
        crc = crc32(chunk, crc);
        size += chunk.length;
        compressed += chunk.length;
        await this.write(chunk);
      }
    }
    const descriptor = Buffer.alloc(16);
    descriptor.writeUInt32LE(0x08074b50, 0);
    descriptor.writeUInt32LE(crc >>> 0, 4);
    descriptor.writeUInt32LE(compressed, 8);
    descriptor.writeUInt32LE(size, 12);
    await this.write(descriptor);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(flags, 8);
    entry.writeUInt16LE(method, 10);
    entry.writeUInt16LE(DOS_TIME, 12);
    entry.writeUInt16LE(DOS_DATE, 14);
    entry.writeUInt32LE(crc >>> 0, 16);
    entry.writeUInt32LE(compressed, 20);
    entry.writeUInt32LE(size, 24);
    entry.writeUInt16LE(nameBytes.length, 28);
    entry.writeUInt32LE(start, 42);
    this.central.push(entry, nameBytes);
    this.count++;
    return size;
  }

  /** Writes the central directory; returns the archive's size and SHA-256. */
  async finish(): Promise<{ bytes: number; sha256: string }> {
    const directory = Buffer.concat(this.central);
    const at = this.offset;
    await this.write(directory);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(this.count, 8);
    end.writeUInt16LE(this.count, 10);
    end.writeUInt32LE(directory.length, 12);
    end.writeUInt32LE(at, 16);
    await this.write(end);
    return { bytes: this.offset, sha256: this.hash.digest('hex') };
  }
}

/** Made-up bytes for an attachment POII lists as not read (a picture in a ChatGPT archive). */
function filler(seed: string, bytes: number): Buffer {
  const rand = seededRng(seed);
  const out = Buffer.alloc(bytes);
  for (let i = 0; i < bytes; i++) out[i] = Math.floor(rand() * 256);
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return out;
}

export function checkArchiveOptions(options: ArchiveOptions): void {
  const { conversations, mb, seed, kind } = options;
  if (!Number.isInteger(conversations) || conversations < 1 || conversations > 100_000) throw new Error('--conversations takes a whole number from 1 to 100000');
  if (!Number.isFinite(mb) || mb <= 0 || mb > 3_000) throw new Error('--mb takes a number above 0 and at most 3000');
  if (!/^[\w.-]{1,64}$/.test(seed)) throw new Error('--seed takes 1 to 64 letters, digits, dots, dashes or underscores');
  if (kind !== 'chatgpt' && kind !== 'claude') throw new Error('--kind takes chatgpt or claude');
}

/** Writes the archive to `path` (replacing a file there). */
export async function writeSyntheticArchive(path: string, options: ArchiveOptions): Promise<ArchiveResult> {
  checkArchiveOptions(options);
  const { conversations, mb, seed, kind } = options;
  const started = Date.now();
  const plan: SyntheticPlan = { seed, sources: conversations, sizes: planSizes(`${seed}:archive`, conversations, (mb * 1_000_000) / JSON_PER_RENDERED[kind]) };
  const projects = projectIds(seed, kind);
  const placing = seededRng(`${seed}:archive:placing`);
  const account = seededUuid(seededRng(`${seed}:archive:account`), 4);
  const tally = { messages: 0, inProjects: 0, branches: 0, largest: 0 };
  const json = createHash('sha256');

  async function* conversationsJson(): AsyncGenerator<Buffer> {
    const start = Buffer.from('[', 'utf8');
    json.update(start);
    yield start;
    for (let index = 0; index < conversations; index++) {
      const { conversation, branch } = syntheticConversation(plan, index, kind);
      // One conversation in five sits in one of three projects.
      const projectId = placing() < 0.2 ? projects[Math.floor(placing() * PROJECTS)]! : null;
      const raw = kind === 'chatgpt' ? chatgptConversation(conversation, branch, projectId) : claudeConversation(conversation, projectId, account);
      const bytes = Buffer.from(`${index ? ',\n' : '\n'}${JSON.stringify(raw)}`, 'utf8');
      tally.messages += conversation.messages.length;
      tally.inProjects += projectId ? 1 : 0;
      tally.branches += branch && kind === 'chatgpt' ? 1 : 0;
      tally.largest = Math.max(tally.largest, bytes.length);
      json.update(bytes);
      yield bytes;
    }
    const end = Buffer.from('\n]\n', 'utf8');
    json.update(end);
    yield end;
  }

  const file = await open(path, 'w');
  try {
    const zip = new ZipStream(file);
    const small = (text: string) => [Buffer.from(text, 'utf8')];
    const jsonBytes = await zip.add('conversations.json', conversationsJson(), !options.store);
    if (kind === 'chatgpt') {
      await zip.add('user.json', small(JSON.stringify({ id: `user-${account.replace(/-/g, '').slice(0, 24)}`, chatgpt_plus_user: false })), true);
      await zip.add('message_feedback.json', small('[]'), true);
      await zip.add('shared_conversations.json', small('[]'), true);
      await zip.add('chat.html', small('<!DOCTYPE html>\n<html><head><title>Made-up archive</title></head><body><p>A synthetic archive for a measurement.</p></body></html>\n'), true);
      for (let i = 0; i < 3; i++) {
        const id = seededUuid(seededRng(`${seed}:archive:file:${i}`), 4).replace(/-/g, '').slice(0, 24);
        await zip.add(`file-${id}-sketch.png`, [filler(`${seed}:archive:file:${i}`, 4_096)], false);
      }
    } else {
      await zip.add('users.json', small(JSON.stringify([{ uuid: account }])), true);
      await zip.add('projects.json', small(JSON.stringify(projects.map((uuid, i) => ({
        uuid, name: `Made-up project ${i + 1}`, description: '', is_private: true, created_at: '2025-01-01T00:00:00.000000Z',
        updated_at: '2025-01-01T00:00:00.000000Z', docs: [],
      })))), true);
    }
    const written = await zip.finish();
    return {
      kind, seed, conversations, messages: tally.messages, inProjects: tally.inProjects, projects: PROJECTS, branches: tally.branches,
      bytes: written.bytes, sha256: written.sha256, jsonBytes, jsonSha256: json.digest('hex'), largestJsonBytes: tally.largest,
      ms: Date.now() - started,
    };
  } finally {
    await file.close();
  }
}

export function archiveOptionsFrom(args: string[]): ArchiveOptions & { out: string } {
  const value = (name: string, fallback: string) => {
    const at = args.indexOf(name);
    if (at === -1) return fallback;
    const v = args[at + 1];
    if (v === undefined || v.startsWith('--')) throw new Error(`${name} needs a value`);
    return v;
  };
  for (const arg of args) {
    if (arg.startsWith('--') && !['--out', '--conversations', '--mb', '--seed', '--kind', '--store'].includes(arg)) throw new Error(`Unknown option ${arg}`);
  }
  const out = value('--out', '');
  if (!out) throw new Error('--out names the file to write (outside the repository)');
  const options = {
    out, conversations: Number(value('--conversations', '500')), mb: Number(value('--mb', '300')), seed: value('--seed', 'poii'),
    kind: value('--kind', 'chatgpt') as ArchiveKind, store: args.includes('--store'),
  };
  checkArchiveOptions(options);
  return options;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const { out, ...options } = archiveOptionsFrom(process.argv.slice(2));
    console.info(JSON.stringify({ event: 'synthetic.archive.finished', ...(await writeSyntheticArchive(out, options)) }));
  } catch (error) {
    console.error(JSON.stringify({ event: 'synthetic.archive.error', error: error instanceof Error ? error.message : String(error) }));
    process.exitCode = 1;
  }
}
