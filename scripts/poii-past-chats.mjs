#!/usr/bin/env node
// Brings a person's past AI chats into POII by itself (ADR-0029, docs/past-chats.md). Run on the person's own computer, by
// hand, by its scheduler, or with --watch. Node 24, no dependencies.
//
//   node scripts/poii-past-chats.mjs [--dry-run] [--watch] [--config <file>]
//
// It does nothing without ~/.poii/past-chats.json saying `"enabled": true`, and reads only what that file names:
//   - exportsFolder: ChatGPT and Claude data exports (the ZIP, or the conversations JSON inside it) saved there. Neither
//     service lets a program fetch a person's past chats, so asking for the export stays with the person.
//   - claudeCodeProjects: Claude Code sessions of those projects, reduced to typed prompts and final answers with
//     secret-looking lines withheld, by the hook's own code (docs/claude-code-hook.md).
// It only adds sources: a `propose` token cannot confirm anything. It never prints a token or a chat's text.
import { createHash } from 'node:crypto';
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';
import { apiBase, buildSource, BUILTIN_REDACTIONS, CAPTURE_KINDS, compileRedactions, extractMessages, readCaptureConfig, readEnvFile } from './poii-hook.mjs';

const WATCH_EVERY_MS = 15 * 60_000;
/** A file or session changed this recently may still be growing: it is left for the next run. */
const SETTLE_MS = { export: 60_000, session: 10 * 60_000 };
const MAX_BATCH = { chatgpt: 20, claude: 20, claude_code: 10 };
const MAX_BATCH_BYTES = 4 * 1024 * 1024;
const MAX_JSON_BYTES = 500 * 1024 * 1024;
const MAX_SESSION_BYTES = 100 * 1024 * 1024;
const MAX_SESSION_CHARS = 5_000_000;
const REQUEST_TIMEOUT_MS = 80_000;
const CONVERSATIONS_FILE = /(?:^|\/)conversations(?:-\d+)?\.json$/i;

const sha = text => createHash('sha256').update(text).digest('hex');
const stamp = stat => `${stat.size}:${Math.floor(stat.mtimeMs)}`;

export function readConfig(file) {
  if (!existsSync(file)) return null;
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  if (raw?.enabled !== true) return null;
  const { exportsFolder = null, claudeCodeProjects = [], envFile = null, aiAllowed = false, redact = [] } = raw;
  for (const [name, value] of Object.entries({ exportsFolder, envFile })) {
    if (value !== null && !(typeof value === 'string' && isAbsolute(value))) throw new Error(`"${name}" must be a full path`);
  }
  if (!Array.isArray(claudeCodeProjects) || claudeCodeProjects.some(p => typeof p !== 'string' || !isAbsolute(p))) {
    throw new Error('"claudeCodeProjects" must be a list of full paths');
  }
  if (typeof aiAllowed !== 'boolean') throw new Error('"aiAllowed" must be true or false');
  return { exportsFolder, claudeCodeProjects, envFile, aiAllowed, redactions: compileRedactions(redact) };
}

// ----- exports --------------------------------------------------------------------------------------------

/** The conversations files inside a ZIP, inflated one at a time. The whole ZIP, pictures included, is never held. */
export function* zipConversationFiles(file) {
  const fd = openSync(file, 'r');
  try {
    const size = fstatSync(fd).size;
    const read = (at, length) => {
      const bytes = Buffer.alloc(length);
      if (at < 0 || readSync(fd, bytes, 0, length, at) !== length) throw new Error('the ZIP file is incomplete');
      return bytes;
    };
    const tail = read(Math.max(0, size - 65_557), Math.min(size, 65_557));
    const end = tail.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
    if (end < 0) throw new Error('not a ZIP file');
    const directoryAt = tail.readUInt32LE(end + 16);
    if (directoryAt === 0xffffffff) throw new Error('a ZIP file this large must be unpacked first');
    const directory = read(directoryAt, tail.readUInt32LE(end + 12));
    for (let at = 0; at + 46 <= directory.length && directory.readUInt32LE(at) === 0x02014b50;) {
      const nameLength = directory.readUInt16LE(at + 28);
      const name = directory.toString('utf8', at + 46, at + 46 + nameLength);
      if (CONVERSATIONS_FILE.test(name)) {
        const method = directory.readUInt16LE(at + 10);
        const packed = directory.readUInt32LE(at + 20);
        const headerAt = directory.readUInt32LE(at + 42);
        if (packed > MAX_JSON_BYTES) throw new Error(`${basename(name)} is too large`);
        const header = read(headerAt, 30);
        const data = read(headerAt + 30 + header.readUInt16LE(26) + header.readUInt16LE(28), packed);
        if (method !== 0 && method !== 8) throw new Error(`${basename(name)} is packed in a way this script cannot read`);
        yield (method === 8 ? inflateRawSync(data, { maxOutputLength: MAX_JSON_BYTES }) : data).toString('utf8');
      }
      at += 46 + nameLength + directory.readUInt16LE(at + 30) + directory.readUInt16LE(at + 32);
    }
  } finally {
    closeSync(fd);
  }
}

/** Which service a conversation in an export came from, by the shape each one uses; null when neither. */
const toolOf = c => (c?.mapping && typeof c.mapping === 'object' ? 'chatgpt' : Array.isArray(c?.chat_messages) ? 'claude' : null);

function* exportFiles(folder) {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (entry.isFile() && (/\.zip$/i.test(entry.name) || CONVERSATIONS_FILE.test(entry.name))) yield join(folder, entry.name);
  }
}

function* conversationsIn(file) {
  const texts = /\.zip$/i.test(file) ? zipConversationFiles(file) : [readFileSync(file, 'utf8')];
  for (const text of texts) {
    const list = JSON.parse(text.replace(/^\uFEFF/, ''));
    if (!Array.isArray(list)) throw new Error('not a list of conversations');
    for (const conversation of list) {
      const tool = toolOf(conversation);
      if (tool) yield { tool, id: String(conversation.conversation_id ?? conversation.id ?? conversation.uuid), item: conversation };
    }
  }
}

// ----- Claude Code ----------------------------------------------------------------------------------------

const real = path => {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
};

/** The session files Claude Code keeps for a project: its folder is the project's path with every other sign a dash. */
function* sessionFiles(claudeDir, project) {
  const folder = join(claudeDir, 'projects', project.replace(/[^a-zA-Z0-9]/g, '-'));
  if (!existsSync(folder)) return;
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (entry.isFile() && /^[A-Za-z0-9-]{1,100}\.jsonl$/.test(entry.name)) yield join(folder, entry.name);
  }
}

/** The session as the hook would send it; null when it holds nothing to keep or belongs to another folder. */
export function readSession(file, project, redactions) {
  const text = readFileSync(file, 'utf8');
  // Two folders can share a name once signs become dashes, so the session itself must name this one.
  const cwd = /"cwd"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(text);
  if (!cwd || real(JSON.parse(cwd[1])) !== real(project)) return null;
  // A project that has the hook's own settings keeps them: what it captures and what else it withholds.
  const own = readCaptureConfig(project);
  const capture = own?.capture ?? CAPTURE_KINDS;
  const sessionId = basename(file, '.jsonl');
  const built = buildSource({
    sessionId, projectName: basename(project), messages: extractMessages(text), capture,
    redactions: [...(own?.redactions ?? BUILTIN_REDACTIONS), ...redactions],
  });
  if (!built.messages.length || built.content.length > MAX_SESSION_CHARS) return null;
  return { sessionId, projectName: basename(project), content: built.content, captured: capture, messages: built.messages, redaction: built.redaction };
}

// ----- one run --------------------------------------------------------------------------------------------

/** What was already sent, so a run sends only what is new. Losing it is harmless: POII recognises what it holds. */
function openState(file) {
  let state = { files: {}, chats: {} };
  try {
    const read = JSON.parse(readFileSync(file, 'utf8'));
    if (read?.files && read?.chats) state = read;
  } catch { /* first run, or a damaged file: start again */ }
  return {
    ...state,
    save() {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(`${file}.new`, JSON.stringify({ files: state.files, chats: state.chats }), { mode: 0o600 });
      renameSync(`${file}.new`, file);
    },
  };
}

/** POII could not be reached or refused: the run ends, unlike a file that cannot be read, which is only left out. */
class SendError extends Error {}

function sender({ base, token, aiAllowed, dryRun, counts }) {
  const queues = new Map();
  const send = async tool => {
    const queue = queues.get(tool);
    queues.delete(tool);
    if (!queue?.items.length) return;
    if (dryRun) {
      counts.found = (counts.found ?? 0) + queue.items.length;
      return;
    }
    let response;
    try {
      response = await fetch(`${base}/v1/past-chats`, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        headers: { 'content-type': 'application/json', accept: 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ tool, aiAllowed, [tool === 'claude_code' ? 'sessions' : 'conversations']: queue.items.map(i => i.item) }),
      });
    } catch {
      throw new SendError('POII could not be reached');
    }
    const body = await response.json().catch(() => null);
    if (!response.ok || body?.results?.length !== queue.items.length) {
      throw new SendError(response.status === 404 ? 'POII does not take past chats: the feature is switched off, or the address is wrong'
        : `POII answered ${response.status} ${body?.error ?? ''}`.trim());
    }
    body.results.forEach(({ outcome }, i) => {
      counts[outcome] = (counts[outcome] ?? 0) + 1;
      queue.items[i].sent();
    });
  };
  return {
    async add(tool, item, sent) {
      const bytes = Buffer.byteLength(JSON.stringify(item));
      const queue = queues.get(tool);
      if (queue && (queue.items.length >= MAX_BATCH[tool] || queue.bytes + bytes > MAX_BATCH_BYTES)) await send(tool);
      if (!queues.has(tool)) queues.set(tool, { items: [], bytes: 0 });
      const open = queues.get(tool);
      open.items.push({ item, sent });
      open.bytes += bytes;
    },
    async flush() {
      for (const tool of [...queues.keys()]) await send(tool);
    },
  };
}

/** One pass over everything the settings name. Returns how many chats had each outcome. Throws when POII cannot be used. */
export async function runOnce({ configFile, env = process.env, claudeDir = env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), dryRun = false, now = Date.now(), log = console.error }) {
  const config = readConfig(configFile);
  if (!config) {
    log(`Nothing done: ${configFile} is missing or does not say "enabled": true.`);
    return null;
  }
  let settings = env;
  // The address and the token come from one place together, as for the hook.
  if (!env.POII_API_URL && !env.POII_TOKEN && config.envFile) settings = readEnvFile(config.envFile);
  if (!dryRun && !(settings.POII_API_URL && /^poii_[A-Za-z0-9_-]+$/.test(settings.POII_TOKEN ?? ''))) {
    throw new Error('Set POII_API_URL and POII_TOKEN together, in the environment or in the "envFile"');
  }
  const counts = {};
  const state = openState(join(dirname(configFile), 'past-chats-state.json'));
  const out = sender({ base: dryRun ? null : apiBase(settings.POII_API_URL), token: settings.POII_TOKEN, aiAllowed: config.aiAllowed, dryRun, counts });

  /** Reads one file unless it is unchanged or still growing; remembers it once everything in it was sent. */
  const each = async (file, settle, read) => {
    let stat;
    try {
      stat = statSync(file);
    } catch {
      return; // Gone since the folder was listed.
    }
    if (state.files[file] === stamp(stat) || now - stat.mtimeMs < settle) return;
    try {
      const found = read(stat);
      for (const { tool, id, item } of found) {
        const key = `${tool}:${id}`;
        const hash = sha(JSON.stringify(item));
        if (state.chats[key] !== hash) await out.add(tool, item, () => { state.chats[key] = hash; });
      }
    } catch (error) {
      if (error instanceof SendError) throw error;
      log(`${basename(file)} was left out: ${error.message}`);
      return;
    }
    await out.flush();
    if (!dryRun) {
      state.files[file] = stamp(stat);
      state.save();
    }
  };

  try {
    if (config.exportsFolder) {
      if (!existsSync(config.exportsFolder)) log('The exports folder does not exist.');
      else for (const file of exportFiles(config.exportsFolder)) await each(file, SETTLE_MS.export, () => conversationsIn(file));
    }
    for (const project of config.claudeCodeProjects) {
      for (const file of sessionFiles(claudeDir, project)) {
        await each(file, SETTLE_MS.session, stat => {
          if (stat.size > MAX_SESSION_BYTES) throw new Error('the session is too large');
          const session = readSession(file, project, config.redactions);
          return session ? [{ tool: 'claude_code', id: session.sessionId, item: session }] : [];
        });
      }
    }
  } finally {
    if (!dryRun) state.save(); // What was sent before a failure is not sent again.
  }
  const words = Object.entries(counts).map(([outcome, n]) => `${n} ${outcome}`).join(', ');
  log(dryRun ? `Would send ${counts.found ?? 0} chats.` : words ? `Past chats: ${words}.` : 'Past chats: nothing new.');
  return counts;
}

async function main(args) {
  const at = args.indexOf('--config');
  const configFile = at < 0 ? join(homedir(), '.poii', 'past-chats.json') : resolve(args[at + 1] ?? '');
  const dryRun = args.includes('--dry-run');
  for (;;) {
    try {
      await runOnce({ configFile, dryRun });
    } catch (error) {
      console.error(`Past chats stopped: ${error.message}. The rest is sent on the next run.`);
      process.exitCode = 1;
    }
    if (!args.includes('--watch')) return;
    process.exitCode = 0;
    await new Promise(done => setTimeout(done, WATCH_EVERY_MS));
  }
}

if (process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url))) await main(process.argv.slice(2));
