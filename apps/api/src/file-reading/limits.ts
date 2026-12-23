// ADR-0025 §8: the limits on reading a file that is not text. Each is a setting (POII_FILE_READ_*); the defaults are the
// ADR's (defaults, owner to confirm). Passing one makes the whole file `not_read` with `too_large` or `stopped`: a text
// layer is never cut short.
import type { ExtractLimits } from './extractor.js';

const MB = 1024 * 1024;

/** The child's own limits, which run-child.ts holds from the outside. */
export interface ChildLimits {
  /** Wall-clock time for one file, start to answer, in milliseconds: 120 seconds. */
  timeMs: number;
  /** The child's JavaScript heap (`--max-old-space-size`), in MB: 256. */
  heapMb: number;
  /** The child's resident memory, watched by the API; passing it kills the child. In MB: 384. */
  rssMb: number;
  /**
   * Linux only: the most private writable memory the kernel lets the child map (RLIMIT_DATA), in MB. It stops at once
   * what the watcher, which looks every `watchMs`, could see too late: one allocation of a gigabyte. Node counts
   * against it the address space V8 reserves at start (about 575 MB with Node 24 on x64, whatever the heap limit), so
   * it is that plus the resident limit, rounded up: `rssMb` + NODE_RESERVED_MB. A child that cannot start under it
   * is POII's failure (run-child.ts), never the file's.
   */
  dataMb: number;
  /** How often the API looks at the child's resident memory, in milliseconds: 50. */
  watchMs: number;
  /** The bytes of one original that the child is given. Larger files are `too_large` before a child starts. */
  maxInputBytes: number;
  /** The map and the rest of the answer apart from the text, in bytes, as the child sends it: 16 MB. */
  maxMapBytes: number;
}

/** Every limit: the extractors' own (PDF 50 MB and 2,000 pages, office files 25 MB, ...) and the child's. */
export type ReadingLimits = ExtractLimits & ChildLimits;

export const DEFAULT_READING_LIMITS: Readonly<ReadingLimits> = Object.freeze({
  maxTextChars: 20_000_000,
  maxPdfBytes: 50 * MB,
  maxPdfPages: 2_000,
  maxOfficeBytes: 25 * MB,
  maxOfficeEntries: 10_000,
  maxOfficePartBytes: 64 * MB,
  maxOfficeUnpackedBytes: 200 * MB,
  maxSheets: 200,
  maxRows: 100_000,
  maxCells: 500_000,
  maxSlides: 2_000,
  timeMs: 120_000,
  heapMb: 256,
  rssMb: 384,
  dataMb: 384 + 640,
  watchMs: 50,
  maxInputBytes: 50 * MB,
  maxMapBytes: 16 * MB,
});

/** The setting that holds each limit. */
export const READING_LIMIT_SETTINGS: Readonly<Record<keyof ReadingLimits, string>> = Object.freeze({
  maxTextChars: 'POII_FILE_READ_MAX_TEXT_CHARS',
  maxPdfBytes: 'POII_FILE_READ_MAX_PDF_BYTES',
  maxPdfPages: 'POII_FILE_READ_MAX_PDF_PAGES',
  maxOfficeBytes: 'POII_FILE_READ_MAX_OFFICE_BYTES',
  maxOfficeEntries: 'POII_FILE_READ_MAX_OFFICE_ENTRIES',
  maxOfficePartBytes: 'POII_FILE_READ_MAX_OFFICE_PART_BYTES',
  maxOfficeUnpackedBytes: 'POII_FILE_READ_MAX_OFFICE_UNPACKED_BYTES',
  maxSheets: 'POII_FILE_READ_MAX_SHEETS',
  maxRows: 'POII_FILE_READ_MAX_ROWS',
  maxCells: 'POII_FILE_READ_MAX_CELLS',
  maxSlides: 'POII_FILE_READ_MAX_SLIDES',
  timeMs: 'POII_FILE_READ_TIME_MS',
  heapMb: 'POII_FILE_READ_HEAP_MB',
  rssMb: 'POII_FILE_READ_RSS_MB',
  dataMb: 'POII_FILE_READ_DATA_MB',
  watchMs: 'POII_FILE_READ_WATCH_MS',
  maxInputBytes: 'POII_FILE_READ_MAX_INPUT_BYTES',
  maxMapBytes: 'POII_FILE_READ_MAX_MAP_BYTES',
});

/** What Node 24 maps at start that RLIMIT_DATA counts (about 575 MB measured on x64), rounded up. */
export const NODE_RESERVED_MB = 640;

/** The smallest value each limit may be set to: below these a child could not start or nothing could be read. */
const FLOORS: Readonly<Partial<Record<keyof ReadingLimits, number>>> = {
  heapMb: 16, rssMb: 64, dataMb: NODE_RESERVED_MB, watchMs: 10, timeMs: 1_000, maxMapBytes: 4_096,
};

/**
 * The limits from the environment: each setting, when present, is a whole number at least its floor (1 for most).
 * `dataMb` defaults to `rssMb` + NODE_RESERVED_MB when only `rssMb` is set, and may not be below `rssMb`; `maxInputBytes` is the
 * larger of the two kinds' byte limits unless it is set. Throws with the setting's name on a bad value.
 */
export function readingLimitsFromEnv(env: Record<string, string | undefined> = process.env): ReadingLimits {
  const limits = { ...DEFAULT_READING_LIMITS } as ReadingLimits;
  const given = new Set<keyof ReadingLimits>();
  for (const name of Object.keys(READING_LIMIT_SETTINGS) as (keyof ReadingLimits)[]) {
    const setting = READING_LIMIT_SETTINGS[name];
    const raw = env[setting];
    if (raw === undefined || raw.trim() === '') continue;
    const value = Number(raw.trim());
    const floor = FLOORS[name] ?? 1;
    if (!/^\d+$/.test(raw.trim()) || !Number.isSafeInteger(value) || value < floor) {
      throw new Error(`${setting} must be a whole number of at least ${floor}`);
    }
    limits[name] = value;
    given.add(name);
  }
  if (!given.has('dataMb')) limits.dataMb = limits.rssMb + NODE_RESERVED_MB;
  if (limits.dataMb < limits.rssMb) throw new Error(`${READING_LIMIT_SETTINGS.dataMb} may not be below ${READING_LIMIT_SETTINGS.rssMb}`);
  if (!given.has('maxInputBytes')) limits.maxInputBytes = Math.max(limits.maxPdfBytes, limits.maxOfficeBytes);
  return limits;
}

/** The part of the limits an extractor is given. */
export function extractLimits(limits: ExtractLimits): ExtractLimits {
  return {
    maxTextChars: limits.maxTextChars, maxPdfBytes: limits.maxPdfBytes, maxPdfPages: limits.maxPdfPages,
    maxOfficeBytes: limits.maxOfficeBytes, maxOfficeEntries: limits.maxOfficeEntries,
    maxOfficePartBytes: limits.maxOfficePartBytes, maxOfficeUnpackedBytes: limits.maxOfficeUnpackedBytes,
    maxSheets: limits.maxSheets, maxRows: limits.maxRows, maxCells: limits.maxCells, maxSlides: limits.maxSlides,
  };
}
