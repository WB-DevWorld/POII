// Dependency-injection tokens. Explicit tokens everywhere: tsx/esbuild does not emit decorator metadata.
export const SETTINGS = 'SETTINGS';
export const DB = 'DB';
export const IDENTITY_PORT = 'IDENTITY_PORT';
export const STORAGE_PORT = 'STORAGE_PORT';
export const AI_EXECUTION_PORT = 'AI_EXECUTION_PORT';
/** ADR-0028 search by meaning: the EmbeddingPort, or null while it is off. */
export const EMBEDDING_PORT = 'EMBEDDING_PORT';
export const AI_TRANSCRIPTION_PORT = 'AI_TRANSCRIPTION_PORT'; // ADR-0029
