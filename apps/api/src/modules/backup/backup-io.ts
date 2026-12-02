// Where a backup's bytes go and where they come from (poii.backup v2). The format code produces and consumes plain
// byte streams; everything about the destination sits behind these few types, so step 3 of ADR-0015 §8 (age
// encryption, age-stage.ts, and a versioned bucket off the server) adds a stage and a sink without touching the format:
//
//   rows → lines → gzip → [stages: age encrypt, by the backup runner] → sink (storage port, backup target, …)
//   source → [stages: age decrypt, only where the owner gives the key] → gunzip → lines → rows
import { pipeline, Readable } from 'node:stream';
import { createGzip } from 'node:zlib';

/** A transform of the byte stream between the format and its sink or source (step 3: age encryption/decryption). */
export type ByteStage = (input: AsyncIterable<Uint8Array>) => AsyncIterable<Uint8Array>;

/**
 * Takes the finished backup's bytes. It must consume the whole stream and make the object appear only once every byte
 * is written (a failed write leaves nothing behind), like `StoragePort.putStream`.
 */
export type BackupSink = (stream: AsyncIterable<Uint8Array>, info: { backupId: string; fileName: string }) => Promise<void>;

/** Opens a backup's bytes from the start. A restore opens it twice: once to check it, once to restore it. */
export type BackupSource = () => Promise<AsyncIterable<Uint8Array>>;

export function applyStages(stream: AsyncIterable<Uint8Array>, stages: readonly ByteStage[] = []): AsyncIterable<Uint8Array> {
  return stages.reduce<AsyncIterable<Uint8Array>>((s, stage) => stage(s), stream);
}

/** gzip as a stream: pulls from `source` only as fast as the reader reads. An error on either side reaches the reader. */
export function gzipStream(source: AsyncIterable<Buffer>, level = 6): AsyncIterable<Buffer> {
  return pipeline(Readable.from(source, { objectMode: false }), createGzip({ level }), () => undefined);
}

/** Passes bytes through while counting them; `onChunk` sees each one (hashing, progress). */
export async function* tap(source: AsyncIterable<Uint8Array>, onChunk: (chunk: Uint8Array) => void): AsyncGenerator<Uint8Array> {
  for await (const chunk of source) {
    onChunk(chunk);
    yield chunk;
  }
}
