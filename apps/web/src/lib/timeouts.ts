// How long the web app waits for the API. Without a limit, one stuck call shows as a page that loads for ever.
//
// ADR-0015 §8, Cloudflare proxy: Cloudflare gives up on a request whose answer has not started within 100 seconds
// (error 524). So no page, action or route handler here waits longer than PROXY_ANSWER_LIMIT_MS less a margin for
// its own work; anything longer belongs in a background job (ADR-0017) that the page checks on.

/** Cloudflare's wait for the first byte of an answer from POII (its "proxy read timeout"). */
export const PROXY_ANSWER_LIMIT_MS = 100_000;

/** Ordinary reads and writes. */
export const API_TIMEOUT_MS = 15_000;

/**
 * Calls that take long: an AI execution, a conversation import, context packs, agent instructions and export
 * downloads. 20 s below the proxy's limit, for reading the request and rendering the answer. Measured on
 * 2026-12-02: importing 50 conversations from a 99 MB export took 29 s, a context pack of 3000 records under 1 s.
 * When the API takes longer it still finishes the work (an AI call keeps waiting for the provider for up to
 * POII_AI_TIMEOUT_MS, and its candidates and cost are saved); the person is told so.
 */
export const API_LONG_TIMEOUT_MS = 80_000;

/**
 * An upload part (ADR-0017) passed on as it arrives: the limit covers receiving the part from the browser, which on a
 * slow connection takes minutes, not waiting for the API, which answers as soon as the last byte is stored.
 */
export const API_TRANSFER_TIMEOUT_MS = 930_000;

/** The proxy's "who is signed in" check before every page. On a timeout the page renders its own notice. */
export const API_SESSION_CHECK_TIMEOUT_MS = 5_000;
