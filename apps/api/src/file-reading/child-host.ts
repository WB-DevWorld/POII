// ADR-0025 §8: what the reading child does, start to end. run-child.ts starts it with the extractor's name and the
// limits as arguments and the file's bytes on its standard input. In order:
// 1. it locks itself down (harden.ts) and keeps standard output for its answer alone (anything else that writes there,
//    the console included, writes nowhere);
// 2. it loads the one extractor it was asked for, and checks that the module is the version its registry entry names;
// 3. it says it is ready (READY, its first output); only then does the API send the file;
// 4. it reads the file's bytes, at most `maxInputBytes`;
// 5. it runs the extractor; a RangeError (out of memory, too deep) makes the file `not_read`/`stopped`, any other error
//    `not_read`/`damaged`, and no error's message leaves the child (it may quote the file);
// 6. it checks the answer (answer.ts): a text over its limit becomes `too_large`, any other fault `damaged`;
// 7. it writes the answer and exits with 0.
// It exits with EXIT_OWN_FAILURE when it cannot do its own work (no such extractor, a module that does not load or
// says another version, arguments it cannot read). That, or any other end before READY (Node could not start under its
// limits, say), is POII's failure, not the file's: the child has not seen a byte of it. Any way of ending after READY
// without an answer (a crash, a kill, an exit) is the file's, and the API says so.
import { BadAnswer, checkExtraction, encodeAnswer } from './answer.js';
import { notRead, tooLarge, type Extraction, type ExtractLimits } from './extractor.js';
import { harden } from './harden.js';
import { sameExtractor, type Registry } from './registry.js';

export const EXIT_OWN_FAILURE = 78;

/** The child's first output, once it is locked down and its extractor is loaded, before it reads the file. */
export const READY = 'poii-reading-child ready\n';

/** What the child is told on its command line, after the extractor's name. */
export interface ChildArguments extends ExtractLimits {
  maxInputBytes: number;
}

function ownFailure(): never {
  process.exit(EXIT_OWN_FAILURE);
}

function readArguments(argv: readonly string[]): { name: string; limits: ChildArguments } {
  const [name, raw] = argv;
  if (typeof name !== 'string' || typeof raw !== 'string') ownFailure();
  let limits: ChildArguments;
  try {
    limits = JSON.parse(raw) as ChildArguments;
  } catch {
    ownFailure();
  }
  for (const value of Object.values(limits)) if (!Number.isSafeInteger(value) || (value as number) < 1) ownFailure();
  return { name, limits };
}

async function readInput(stdin: AsyncIterable<Buffer>, maxBytes: number): Promise<Uint8Array | null> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of stdin) {
    bytes += chunk.length;
    if (bytes > maxBytes) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, bytes);
}

/** The extractor's result, or the state its failure means. Never an error's message. */
async function extractSafely(run: () => Promise<Extraction>): Promise<Extraction> {
  try {
    return await run();
  } catch (error) {
    return notRead(error instanceof RangeError ? 'stopped' : 'damaged');
  }
}

/** Runs the child: see the top of this file. `argv` is what follows the script on the command line. */
export async function runChild(registry: Registry, argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  harden();
  const out = process.stdout;
  const write = out.write.bind(out) as (chunk: string | Uint8Array, callback?: (error?: Error | null) => void) => boolean;
  const silent = () => undefined;
  for (const method of ['log', 'info', 'warn', 'error', 'debug', 'trace', 'dir', 'table'] as const) console[method] = silent;
  out.write = (() => true) as typeof out.write;

  const { name, limits } = readArguments(argv);
  const entry = Object.hasOwn(registry, name) ? registry[name] : undefined;
  if (!entry) ownFailure();
  let extractor;
  try {
    extractor = await entry.load();
  } catch {
    ownFailure();
  }
  if (!sameExtractor(entry, extractor)) ownFailure();
  write(READY);

  const bytes = await readInput(process.stdin, limits.maxInputBytes);
  const { maxInputBytes, ...extractLimits } = limits;
  let extraction = bytes === null
    ? tooLarge({ name: 'maxInputBytes', allowed: maxInputBytes, found: null })
    : await extractSafely(() => extractor.extract(bytes, extractLimits));
  try {
    extraction = checkExtraction(extraction, extractLimits);
  } catch (error) {
    extraction = error instanceof BadAnswer && error.code === 'text_too_long'
      ? tooLarge({ name: 'maxTextChars', allowed: extractLimits.maxTextChars, found: extraction.text.length })
      : notRead('damaged');
  }

  const { head, text } = encodeAnswer(extraction);
  const done = () => process.exit(0);
  if (text.length === 0) write(head, done);
  else {
    write(head);
    write(text, done);
  }
}
