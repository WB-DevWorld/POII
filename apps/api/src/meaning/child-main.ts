// ADR-0028: the process that runs the model. A process of its own, so that the work never holds up a request, and so that
// running out of memory ends this process and not the API (adapters/local-minilm.embedding.ts starts it). It gets text
// over the channel it was started with and answers with vectors; it has no environment, no database and no storage, and
// may read only its own code, the runtime's and the model's files. One window of text at a time, queries first.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as ort from 'onnxruntime-web/wasm';
import { readVocabulary, windows } from './word-pieces.js';

export interface EmbedRequest {
  id: number;
  texts: string[];
  query: boolean;
}
export type ChildMessage = { ready: true } | { id: number; vectors: Float32Array[][] } | { id: number; failed: true };

interface Work {
  request: EmbedRequest;
  /** What is left to run, by text; a query reads its first window only. */
  todo: Array<{ text: number; ids: number[] }>;
  vectors: Float32Array[][];
}

const dir = process.argv[2]!;
const vocabulary = readVocabulary(readFileSync(join(dir, 'vocab.txt'), 'utf8'));
ort.env.wasm.numThreads = 1;
const session = await ort.InferenceSession.create(new Uint8Array(readFileSync(join(dir, 'model.onnx'))), {
  executionProviders: ['wasm'], enableCpuMemArena: false, enableMemPattern: false,
});

/** One window through the model: the mean of its tokens' vectors, at length 1. */
async function run(ids: number[]): Promise<Float32Array> {
  const size = [1, ids.length];
  const filled = (value: bigint) => new ort.Tensor('int64', new BigInt64Array(ids.length).fill(value), size);
  const output = await session.run({
    input_ids: new ort.Tensor('int64', BigInt64Array.from(ids, BigInt), size), attention_mask: filled(1n), token_type_ids: filled(0n),
  });
  const states = output.last_hidden_state!.data as Float32Array;
  const width = states.length / ids.length;
  const mean = new Float32Array(width);
  for (let i = 0; i < states.length; i++) mean[i % width]! += states[i]!;
  const length = Math.hypot(...mean) || 1;
  return mean.map(value => value / length);
}

const queries: Work[] = [];
const stored: Work[] = [];
let busy = false;
const send = (message: ChildMessage) => process.send!(message);

async function work(): Promise<void> {
  if (busy) return;
  busy = true;
  for (let next = queries[0] ?? stored[0]; next; next = queries[0] ?? stored[0]) {
    const queue = next === queries[0] ? queries : stored;
    try {
      const step = next.todo.shift();
      if (step) next.vectors[step.text]!.push(await run(step.ids));
      if (!next.todo.length) {
        queue.splice(queue.indexOf(next), 1);
        send({ id: next.request.id, vectors: next.vectors });
      }
    } catch {
      queue.splice(queue.indexOf(next), 1);
      send({ id: next.request.id, failed: true });
    }
    // Lets a query that arrived meanwhile in, so it waits for one window at most.
    await new Promise(resolve => setImmediate(resolve));
  }
  busy = false;
}

process.on('message', (request: EmbedRequest) => {
  const todo = request.texts.flatMap((text, i) => windows(text, vocabulary).slice(0, request.query ? 1 : undefined).map(ids => ({ text: i, ids })));
  (request.query ? queries : stored).push({ request, todo, vectors: request.texts.map(() => []) });
  void work();
});
process.on('disconnect', () => process.exit(0));
send({ ready: true });
