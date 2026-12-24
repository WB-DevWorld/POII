// ADR-0028: the model's files. They are not in the image or the repository: turning search by meaning on fetches them once
// from the place Chroma publishes them, into the storage volume, and never again. Nothing about POII or its contents is
// sent; the request names only the file. Every byte is checked against the SHA-256 written here before anything reads it.
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable, Transform, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';

export interface ModelRelease {
  url: string;
  sha256: string;
  bytes: number;
  /** The files taken out of the .tar.gz: their path inside it, the name they are kept under, and their SHA-256. */
  files: ReadonlyArray<{ entry: string; name: string; sha256: string }>;
}

/** all-MiniLM-L6-v2 (sentence-transformers, Apache-2.0) as ONNX, the archive and hash chromadb itself downloads and checks. */
export const MINILM: ModelRelease = {
  url: 'https://chroma-onnx-models.s3.amazonaws.com/all-MiniLM-L6-v2/onnx.tar.gz',
  sha256: '913d7300ceae3b2dbc2c50d1de4baacab4be7b9380491c27fab7418616a16ec3',
  bytes: 83_178_821,
  files: [
    { entry: 'onnx/model.onnx', name: 'model.onnx', sha256: '4f148ba8ae9c2c7fbee4af2b132db8d06c6a6545b47fc83bbb98c3d22b8393e6' },
    { entry: 'onnx/vocab.txt', name: 'vocab.txt', sha256: '07eced375cec144d27c900241f3e339478dec958f92fddbc551f295c992038a3' },
  ],
};

const DOWNLOAD_TIMEOUT_MS = 15 * 60_000;

async function sha256Of(path: string): Promise<string | null> {
  const hash = createHash('sha256');
  try {
    await pipeline(createReadStream(path), hash);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  return hash.digest('hex');
}

/** Counts and hashes what passes, and stops a download that is longer than it should be. */
function checked(limit: number, hash: ReturnType<typeof createHash>): Transform {
  let seen = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      seen += chunk.length;
      hash.update(chunk);
      if (seen > limit) done(new Error('The model download is larger than expected'));
      else done(null, chunk);
    },
  });
}

/** Writes the wanted files of a tar stream (512-byte headers, contents padded to 512) and passes over the rest. */
export function untar(wanted: ReadonlyMap<string, string>): Writable {
  let pending = Buffer.alloc(0);
  let left = 0;
  let padding = 0;
  let out: ReturnType<typeof createWriteStream> | null = null;
  const write = (chunk: Buffer) => new Promise<void>((resolve, reject) => {
    out!.write(chunk, error => (error ? reject(error) : resolve()));
  });
  const end = async () => {
    const file = out;
    out = null;
    if (file) await new Promise<void>((resolve, reject) => file.end((error?: Error | null) => (error ? reject(error) : resolve())));
  };
  const take = async (chunk: Buffer) => {
    let data = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    pending = Buffer.alloc(0);
    while (data.length) {
      if (left) {
        const part = data.subarray(0, left);
        if (out) await write(part);
        left -= part.length;
        data = data.subarray(part.length);
        if (!left) await end();
      } else if (padding) {
        const skip = Math.min(padding, data.length);
        padding -= skip;
        data = data.subarray(skip);
      } else if (data.length < 512) {
        pending = Buffer.from(data);
        return;
      } else {
        const header = data.subarray(0, 512);
        data = data.subarray(512);
        const name = header.toString('utf8', 0, 100).replace(/\0.*$/s, '');
        if (!name) continue;
        left = Number.parseInt(header.toString('ascii', 124, 136).replace(/[\0 ]+$/, ''), 8) || 0;
        padding = (512 - (left % 512)) % 512;
        const to = wanted.get(name);
        if (to && left) out = createWriteStream(to);
      }
    }
  };
  return new Writable({
    write(chunk: Buffer, _encoding, done) {
      take(chunk).then(() => done(), done);
    },
    final(done) {
      if (left) done(new Error('The model archive ends early'));
      else done();
    },
    destroy(error, done) {
      out?.destroy();
      done(error);
    },
  });
}

/** The directory holding the model's files, fetched first when they are not there or not what they should be. */
export async function ensureModelFiles(
  storageDir: string, release: ModelRelease = MINILM, log: (event: Record<string, unknown>) => void = () => undefined, signal?: AbortSignal,
): Promise<string> {
  const dir = join(storageDir, 'models', release.sha256.slice(0, 16));
  const right = async (base: string) => {
    for (const file of release.files) if ((await sha256Of(join(base, file.name))) !== file.sha256) return false;
    return true;
  };
  if (await right(dir)) return dir;
  const temporary = `${dir}.${randomUUID()}.tmp`;
  await mkdir(temporary, { recursive: true });
  try {
    log({ event: 'meaning.model.download_started', bytes: release.bytes });
    const timeout = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS);
    const response = await fetch(release.url, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    if (!response.ok || !response.body) throw new Error(`The model download answered ${response.status}`);
    const archive = join(temporary, 'archive');
    const hash = createHash('sha256');
    await pipeline(Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]), checked(release.bytes, hash), createWriteStream(archive));
    if (hash.digest('hex') !== release.sha256) throw new Error('The model download is not the file it should be (SHA-256)');
    await pipeline(createReadStream(archive), createGunzip(), untar(new Map(release.files.map(f => [f.entry, join(temporary, f.name)]))));
    await rm(archive);
    if (!(await right(temporary))) throw new Error('A model file is not what it should be (SHA-256)');
    await rm(dir, { recursive: true, force: true });
    await rename(temporary, dir).catch(async (error: unknown) => {
      // Another process put it there first.
      if (!(await stat(dir).catch(() => null)) || !(await right(dir))) throw error;
    });
    log({ event: 'meaning.model.download_finished' });
    return dir;
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
