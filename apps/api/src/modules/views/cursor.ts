// Where a page of a list ordered by recorded time and id, newest first, ended: the next page starts after it. A place in
// the order, not a number of rows, so a record added or replaced between two pages repeats and skips nothing.
import { badRequest } from '../../common/errors.js';

export interface Cursor { at: string; id: string }

const SHAPE = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3,6}Z) ([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;

export const encodeCursor = (cursor: Cursor): string => Buffer.from(`${cursor.at} ${cursor.id}`).toString('base64url');

export function decodeCursor(text: string): Cursor {
  const match = SHAPE.exec(Buffer.from(text, 'base64url').toString('utf8'));
  if (!match || Number.isNaN(Date.parse(match[1]!))) throw badRequest('validation_failed', 'cursor is not one this list gave');
  return { at: match[1]!, id: match[2]! };
}
