// A minimal ZIP writer for tests: stored or deflated entries, local headers and a central directory. Enough to
// build export archives the way ChatGPT and Claude ship them, without a dependency.
import { crc32, deflateRawSync } from 'node:zlib';

export interface ZipEntry {
  name: string;
  data: Uint8Array | string;
  deflate?: boolean;
  /** For hostile archives: the unpacked size the directory claims, instead of the real one. */
  declaredSize?: number;
  /** For hostile archives: the compression method the directory claims (8 deflate, 0 stored, anything else). */
  method?: number;
  /** For hostile archives: marks the entry as encrypted (general purpose bit 0). */
  encrypted?: boolean;
}

export function makeZip(entries: ZipEntry[]): Buffer<ArrayBuffer> {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const raw = typeof entry.data === 'string' ? Buffer.from(entry.data, 'utf8') : Buffer.from(entry.data);
    const name = Buffer.from(entry.name, 'utf8');
    const method = entry.method ?? (entry.deflate ? 8 : 0);
    const body = entry.deflate ? deflateRawSync(raw) : raw;
    const crc = crc32(raw) >>> 0;
    const size = entry.declaredSize ?? raw.length;
    const flags = 0x0800 | (entry.encrypted ? 1 : 0); // UTF-8 names
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, body);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += local.length + name.length + body.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}
