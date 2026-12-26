// Storage port for original bytes and generated artifacts (BUILD-BASELINE.md §6).
/** Bytes `start` to `end` of an object, `end` exclusive and past `start`. */
export type ByteRange = { start: number; end: number };

export interface StoragePort {
  readonly name: string;
  put(key: string, bytes: Uint8Array): Promise<void>;
  /** Null when the key does not exist. */
  get(key: string): Promise<Uint8Array | null>;
  /** Deleting a missing key is not an error. */
  delete(key: string): Promise<void>;
  /**
   * ADR-0017: writes bytes as they come, never holding the whole object in memory. The object appears under `key`
   * only once every byte is written (a failed write leaves nothing behind).
   */
  putStream(key: string, source: AsyncIterable<Uint8Array>): Promise<{ byteLength: number }>;
  /**
   * ADR-0017: reads an object as a stream; with `range`, only those bytes (`end` exclusive), and nothing else of the
   * object is read. Null when the key does not exist.
   */
  openRead(key: string, range?: ByteRange): Promise<AsyncIterable<Uint8Array> | null>;
  exists(key: string): Promise<boolean>;
}

const KEY = /^[A-Za-z0-9][A-Za-z0-9_.-]*(\/[A-Za-z0-9][A-Za-z0-9_.-]*)*$/;

export function assertStorageKey(key: string): void {
  if (!KEY.test(key) || key.split('/').some(part => part === '..' || part === '.')) {
    throw new Error(`Invalid storage key: ${key}`);
  }
}
