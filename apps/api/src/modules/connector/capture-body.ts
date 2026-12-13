// ADR-0026 §9: the capture route reads at most 2 MB of request body (CAPTURE_MAX_BODY_BYTES), and refuses a larger one
// with 413 capture_request_too_large before parsing it, so nothing of it is saved. Mounted for POST
// /v1/captures/messages ahead of the API's own JSON parser (whose limit is far larger): it reads the body itself and
// leaves it parsed on the request, so that parser has nothing left to read. Any other request passes through untouched.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { CAPTURE_MAX_BODY_BYTES } from '@poii/contracts';
import { v7 } from 'uuid';

export const CAPTURE_MESSAGES_PATH = '/v1/captures/messages';

type Next = (error?: unknown) => void;
type BodyRequest = IncomingMessage & { body?: unknown; _body?: boolean; requestId?: string };

function refuse(res: ServerResponse, req: BodyRequest, status: number, error: string, message: string): void {
  if (res.headersSent) return;
  const body = JSON.stringify({ error, message, requestId: req.requestId ?? v7() });
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body) });
  res.end(body);
}

const tooLarge = (req: BodyRequest, res: ServerResponse) => refuse(res, req, 413, 'capture_request_too_large',
  `A capture request carries at most ${CAPTURE_MAX_BODY_BYTES} bytes; send fewer messages at a time. Nothing of it was saved.`);

/** A body larger than this is not even read to its end: the connection is closed instead. */
const DRAIN_AT_MOST = 64 * 1024 * 1024;

/** Express-style middleware for the capture route's body. */
export function captureBodyLimit(limit = CAPTURE_MAX_BODY_BYTES) {
  return (req: BodyRequest, res: ServerResponse, next: Next): void => {
    if (req.method !== 'POST') { next(); return; }
    const type = String(req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
    if (type !== 'application/json') { next(); return; }
    // Over the limit, the rest is read and thrown away, so the client can read the answer; nothing of it is kept.
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > DRAIN_AT_MOST) {
      tooLarge(req, res);
      req.socket.destroySoon();
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let over = Number.isFinite(declared) && declared > limit;
    let done = false;
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size > DRAIN_AT_MOST) { done = true; tooLarge(req, res); req.socket.destroySoon(); return; }
      if (over || size > limit) { over = true; chunks.length = 0; return; }
      chunks.push(chunk);
    });
    req.on('error', error => { if (!done) { done = true; next(error); } });
    req.on('end', () => {
      if (done) return;
      done = true;
      if (over) { tooLarge(req, res); return; }
      const text = Buffer.concat(chunks).toString('utf8');
      try {
        req.body = text.length ? JSON.parse(text) : {};
      } catch {
        refuse(res, req, 400, 'bad_request', 'The request body is not valid JSON');
        return;
      }
      // Read: the API's JSON parser finds nothing left to read.
      req._body = true;
      next();
    });
  };
}
