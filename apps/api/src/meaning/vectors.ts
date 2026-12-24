// ADR-0028: how a vector is stored and compared. Plain PostgreSQL holds two forms of it, so no extension is needed:
//   - its signs, one bit per number (`bit(384)`): the database finds the nearest few hundred by counting differing bits;
//   - its numbers, one signed byte each (`bytea`): the API then puts those few hundred in their exact order.
import { EMBEDDING_DIMENSIONS } from '../ports/embedding.js';

/** The signs as PostgreSQL writes a bit string: '1' where the number is above zero. */
export function signBits(vector: Float32Array): string {
  if (vector.length !== EMBEDDING_DIMENSIONS) throw new Error(`A vector has ${EMBEDDING_DIMENSIONS} numbers, not ${vector.length}`);
  let bits = '';
  for (const value of vector) bits += value > 0 ? '1' : '0';
  return bits;
}

/** Each number as a signed byte, scaled so that the largest is 127. Only the direction is kept, which is all cosine reads. */
export function toBytes(vector: Float32Array): Buffer {
  if (vector.length !== EMBEDDING_DIMENSIONS) throw new Error(`A vector has ${EMBEDDING_DIMENSIONS} numbers, not ${vector.length}`);
  let largest = 0;
  for (const value of vector) largest = Math.max(largest, Math.abs(value));
  const bytes = Buffer.alloc(vector.length);
  if (largest > 0) for (let i = 0; i < vector.length; i++) bytes.writeInt8(Math.round((vector[i]! / largest) * 127), i);
  return bytes;
}

/** The cosine of a query's vector and a stored one: 1 is the same direction, 0 unrelated. */
export function similarity(query: Float32Array, stored: Buffer): number {
  let dot = 0;
  let a = 0;
  let b = 0;
  for (let i = 0; i < query.length; i++) {
    const q = query[i]!;
    const s = stored.readInt8(i);
    dot += q * s;
    a += q * q;
    b += s * s;
  }
  return a && b ? dot / Math.sqrt(a * b) : 0;
}
