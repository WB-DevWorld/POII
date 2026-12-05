// Reading a ZIP archive entry by entry (yauzl), with limits: an export is never unpacked to disk by its own file
// names, so a path that tries to escape a folder only ever becomes a label. yauzl checks that every entry inflates
// to exactly its declared size, which stops archives that expand enormously. Names are decoded here, not by yauzl:
// yauzl stops the whole archive at a name like "../x", and one odd name must not block a whole export.
import type { Readable } from 'node:stream';
import yauzl from 'yauzl';

export const MAX_ZIP_ENTRIES = 200_000;

export interface ZipReader {
  entryCount: number;
  next(): Promise<yauzl.Entry | null>;
  open(entry: yauzl.Entry): Promise<Readable>;
  close(): void;
}

export function openZip(path: string): Promise<ZipReader> {
  return new Promise((resolve, reject) => {
    yauzl.open(path, { lazyEntries: true, autoClose: false, validateEntrySizes: true, decodeStrings: false }, (error, zip) => {
      if (error || !zip) return reject(error ?? new Error('The ZIP archive could not be opened'));
      if (zip.entryCount > MAX_ZIP_ENTRIES) {
        zip.close();
        return reject(new Error(`The archive holds ${zip.entryCount} files; at most ${MAX_ZIP_ENTRIES} are read`));
      }
      let ended = false;
      resolve({
        entryCount: zip.entryCount,
        next: () => new Promise((done, fail) => {
          if (ended) return done(null);
          const onEntry = (entry: yauzl.Entry) => {
            cleanup();
            // With decodeStrings off the name arrives as bytes: UTF-8 (every current export), shown as text.
            const raw = entry.fileName as unknown;
            entry.fileName = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw);
            done(entry);
          };
          const onEnd = () => {
            ended = true;
            cleanup();
            done(null);
          };
          const onError = (e: Error) => {
            cleanup();
            fail(e);
          };
          const cleanup = () => {
            zip.off('entry', onEntry);
            zip.off('end', onEnd);
            zip.off('error', onError);
          };
          zip.on('entry', onEntry);
          zip.on('end', onEnd);
          zip.on('error', onError);
          zip.readEntry();
        }),
        open: entry => new Promise((done, fail) => zip.openReadStream(entry, (e, stream) => (e || !stream ? fail(e ?? new Error('unreadable entry')) : done(stream)))),
        close: () => zip.close(),
      });
    });
  });
}

/**
 * An archive entry that holds conversations, in any folder, whatever its case: `conversations.json`, or one of the
 * numbered files a current ChatGPT export splits its conversations into (`conversations-000.json`,
 * `conversations-001.json` …). Each is the same JSON array; together they are one list. Nothing else is read as
 * conversations (`conversations-abc.json` and `my-conversations-000.json` are not).
 */
export const isConversationsEntry = (name: string) => /^conversations(?:-\d+)?\.json$/i.test(name.split('/').pop()!);

/** A file name from an archive, safe to show: no control characters, at most 300 characters. */
export const displayName = (name: string) => name.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 300);
