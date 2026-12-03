// Reading and writing PNG files for the install icons and screenshots (ADR-0015 §10) with node:zlib only, no image
// library. Chromium's screenshots are re-encoded losslessly and smaller: as a palette when the picture has at most
// 256 colours, without an alpha channel when it is opaque, and with whichever row filters and zlib settings give the
// smallest file. Only what POII's own files need: 8 bits per sample, no interlacing, colour types 2, 3 and 6.
import { constants, crc32, deflateSync, inflateSync } from 'node:zlib';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** PNG colour types (PNG specification, IHDR). */
export const COLOUR = { grey: 0, rgb: 2, palette: 3, greyAlpha: 4, rgba: 6 } as const;

export type PngInfo = {
  width: number;
  height: number;
  bitDepth: number;
  colourType: number;
  /** True when a pixel can be transparent: an alpha channel or a tRNS chunk. */
  transparency: boolean;
};

/** An image as 8-bit RGBA, row after row, not premultiplied. */
export type Rgba = { width: number; height: number; data: Uint8Array };

type Chunk = { type: string; data: Buffer };

function readChunks(file: Uint8Array): Chunk[] {
  const buf = Buffer.from(file.buffer, file.byteOffset, file.byteLength);
  if (buf.length < 8 || !buf.subarray(0, 8).equals(SIGNATURE)) throw new Error('not a PNG file');
  const chunks: Chunk[] = [];
  let at = 8;
  while (at + 12 <= buf.length) {
    const length = buf.readUInt32BE(at);
    const type = buf.toString('latin1', at + 4, at + 8);
    if (at + 12 + length > buf.length) throw new Error(`PNG chunk ${type} runs past the end of the file`);
    if (crc32(buf.subarray(at + 4, at + 8 + length)) !== buf.readUInt32BE(at + 8 + length)) throw new Error(`PNG chunk ${type} has a bad CRC`);
    chunks.push({ type, data: buf.subarray(at + 8, at + 8 + length) });
    at += 12 + length;
    if (type === 'IEND') break;
  }
  if (chunks[0]?.type !== 'IHDR' || chunks[0].data.length !== 13) throw new Error('PNG file does not start with IHDR');
  if (chunks.at(-1)?.type !== 'IEND') throw new Error('PNG file has no IEND');
  return chunks;
}

/** Size, sample format and transparency, from the IHDR chunk (and whether a tRNS chunk follows). */
export function pngInfo(file: Uint8Array): PngInfo {
  const chunks = readChunks(file);
  const ihdr = chunks[0]!.data;
  const colourType = ihdr[9]!;
  return {
    width: ihdr.readUInt32BE(0),
    height: ihdr.readUInt32BE(4),
    bitDepth: ihdr[8]!,
    colourType,
    transparency: colourType === COLOUR.greyAlpha || colourType === COLOUR.rgba || chunks.some(chunk => chunk.type === 'tRNS'),
  };
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** The value a filter predicts for a byte from its left (a), upper (b) and upper-left (c) neighbours. */
function predict(filter: number, a: number, b: number, c: number): number {
  switch (filter) {
    case 0: return 0;
    case 1: return a;
    case 2: return b;
    case 3: return (a + b) >> 1;
    case 4: return paeth(a, b, c);
    default: throw new Error(`unknown PNG filter ${filter}`);
  }
}

export function decodePng(file: Uint8Array): Rgba {
  const chunks = readChunks(file);
  const { width, height, bitDepth, colourType } = pngInfo(file);
  const channels = colourType === COLOUR.rgba ? 4 : colourType === COLOUR.rgb ? 3 : colourType === COLOUR.palette ? 1 : 0;
  const interlace = chunks[0]!.data[12];
  if (bitDepth !== 8 || channels === 0 || interlace !== 0) {
    throw new Error(`unsupported PNG: bit depth ${bitDepth}, colour type ${colourType}, interlace ${interlace}`);
  }
  const palette = chunks.find(chunk => chunk.type === 'PLTE')?.data;
  const alphas = chunks.find(chunk => chunk.type === 'tRNS')?.data;
  if (colourType === COLOUR.palette && !palette) throw new Error('PNG palette image without PLTE');
  if (alphas && colourType !== COLOUR.palette) throw new Error('unsupported PNG: tRNS outside a palette image');
  const raw = inflateSync(Buffer.concat(chunks.filter(chunk => chunk.type === 'IDAT').map(chunk => chunk.data)));
  const stride = width * channels;
  if (raw.length !== height * (stride + 1)) throw new Error('PNG image data has the wrong length');

  const samples = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const from = y * (stride + 1) + 1;
    const row = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? samples[row + x - channels]! : 0;
      const b = y > 0 ? samples[row - stride + x]! : 0;
      const c = x >= channels && y > 0 ? samples[row - stride + x - channels]! : 0;
      samples[row + x] = (raw[from + x]! + predict(filter, a, b, c)) & 0xff;
    }
  }

  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const o = i * 4;
    if (colourType === COLOUR.palette) {
      const index = samples[i]!;
      if (index * 3 + 2 >= palette!.length) throw new Error('PNG palette index out of range');
      data[o] = palette![index * 3]!;
      data[o + 1] = palette![index * 3 + 1]!;
      data[o + 2] = palette![index * 3 + 2]!;
      data[o + 3] = alphas && index < alphas.length ? alphas[index]! : 255;
    } else {
      const p = i * channels;
      data[o] = samples[p]!;
      data[o + 1] = samples[p + 1]!;
      data[o + 2] = samples[p + 2]!;
      data[o + 3] = channels === 4 ? samples[p + 3]! : 255;
    }
  }
  return { width, height, data };
}

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(data, crc32(head.subarray(4))), 0);
  return Buffer.concat([head, data, crc]);
}

/** Rows with a filter byte each: filter 0 throughout, or per row the filter whose output is smallest in magnitude. */
function filterRows(samples: Uint8Array, height: number, stride: number, bpp: number, adaptive: boolean): Buffer {
  const out = Buffer.alloc(height * (stride + 1));
  const candidate = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const row = y * stride;
    const to = y * (stride + 1);
    let best = Infinity;
    for (const filter of adaptive ? [0, 1, 2, 3, 4] : [0]) {
      let score = 0;
      for (let x = 0; x < stride; x++) {
        const a = x >= bpp ? samples[row + x - bpp]! : 0;
        const b = y > 0 ? samples[row - stride + x]! : 0;
        const c = x >= bpp && y > 0 ? samples[row - stride + x - bpp]! : 0;
        const value = (samples[row + x]! - predict(filter, a, b, c)) & 0xff;
        candidate[x] = value;
        score += value < 128 ? value : 256 - value;
      }
      if (score < best) {
        best = score;
        out[to] = filter;
        candidate.copy(out, to + 1);
      }
    }
  }
  return out;
}

/**
 * The smallest lossless PNG of an image this encoder can make: a palette (with tRNS when some colour is not fully
 * opaque) for at most 256 colours, otherwise RGB when every pixel is opaque, otherwise RGBA.
 */
export function encodePng({ width, height, data }: Rgba): Buffer {
  const pixels = width * height;
  if (data.length !== pixels * 4) throw new Error('image data does not match its size');
  let opaque = true;
  const colours = new Map<number, number>();
  for (let i = 0; i < pixels; i++) {
    const o = i * 4;
    if (data[o + 3] !== 255) opaque = false;
    if (colours.size > 256) continue;
    const key = ((data[o]! << 24) | (data[o + 1]! << 16) | (data[o + 2]! << 8) | data[o + 3]!) >>> 0;
    if (!colours.has(key)) colours.set(key, colours.size);
  }

  let colourType: number;
  let bpp: number;
  let samples: Uint8Array;
  const extra: Buffer[] = [];
  if (colours.size <= 256) {
    // Colours that are not fully opaque first, so the tRNS chunk lists only them.
    const ordered = [...colours.keys()].sort((x, y) => Number((x & 0xff) === 0xff) - Number((y & 0xff) === 0xff));
    const index = new Map(ordered.map((key, i) => [key, i]));
    const plte = Buffer.alloc(ordered.length * 3);
    ordered.forEach((key, i) => {
      plte[i * 3] = key >>> 24;
      plte[i * 3 + 1] = (key >>> 16) & 0xff;
      plte[i * 3 + 2] = (key >>> 8) & 0xff;
    });
    extra.push(chunk('PLTE', plte));
    const translucent = ordered.filter(key => (key & 0xff) !== 0xff).map(key => key & 0xff);
    if (translucent.length) extra.push(chunk('tRNS', Buffer.from(translucent)));
    samples = new Uint8Array(pixels);
    for (let i = 0; i < pixels; i++) {
      const o = i * 4;
      samples[i] = index.get(((data[o]! << 24) | (data[o + 1]! << 16) | (data[o + 2]! << 8) | data[o + 3]!) >>> 0)!;
    }
    colourType = COLOUR.palette;
    bpp = 1;
  } else if (opaque) {
    samples = new Uint8Array(pixels * 3);
    for (let i = 0; i < pixels; i++) samples.set(data.subarray(i * 4, i * 4 + 3), i * 3);
    colourType = COLOUR.rgb;
    bpp = 3;
  } else {
    samples = data;
    colourType = COLOUR.rgba;
    bpp = 4;
  }

  let idat: Buffer | undefined;
  for (const adaptive of [false, true]) {
    const rows = filterRows(samples, height, width * bpp, bpp, adaptive);
    for (const strategy of [constants.Z_DEFAULT_STRATEGY, constants.Z_FILTERED]) {
      const packed = deflateSync(rows, { level: 9, memLevel: 9, strategy });
      if (!idat || packed.length < idat.length) idat = packed;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = colourType;
  return Buffer.concat([SIGNATURE, chunk('IHDR', ihdr), ...extra, chunk('IDAT', idat!), chunk('IEND', Buffer.alloc(0))]);
}
