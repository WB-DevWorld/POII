// ADR-0028 search by meaning: the port that turns text into vectors that can be compared by meaning. The one adapter is
// a small model on POII's own server (adapters/local-minilm.embedding.ts): text goes to no provider and costs nothing.
// A provider's embeddings would be new spending and a disclosure: they would need the caps, the consent modes and the
// owner's yes, and are not built.

/** How many numbers a vector has. The database columns are of this size (db/schema/meaning.ts). */
export const EMBEDDING_DIMENSIONS = 384;

/** The model is not there to answer now: still being fetched or started, stopped, or too slow for a waiting person. */
export class EmbeddingUnavailable extends Error {
  /** Logged with the failure: names the reason, never text. */
  readonly code: string;

  constructor(readonly detail: string) {
    super(`The meaning model cannot answer now (${detail})`);
    this.code = `embedding_${detail}`;
    this.name = 'EmbeddingUnavailable';
  }
}

export interface EmbeddingPort {
  /** Names the model and how its vectors are made. Vectors of different names are never compared. */
  readonly model: string;
  /** Fetches and starts what the adapter needs. Safe to call again; rejects when it cannot be made ready. */
  start(): Promise<void>;
  /** For stored text. One list per text, in order: a text longer than the model reads at once gives several vectors. */
  embed(texts: readonly string[]): Promise<Float32Array[][]>;
  /** For a query a person waits for: goes before stored text, never starts the model, and rejects after `timeoutMs`. */
  embedQuery(text: string, timeoutMs: number): Promise<Float32Array>;
  close(): Promise<void>;
}
