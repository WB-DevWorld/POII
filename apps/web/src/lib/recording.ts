// ADR-0029: sound becomes 16 kHz mono 16-bit WAV in the browser, so the API knows a part's length (and so its cost)
// from its size and never has to read an unknown audio format. Pure, so the unit tests can load it.
// (@poii/contracts MEETING_AUDIO_SAMPLE_RATE, repeated so the page does not load the contracts; a test compares them.)
export const RATE = 16_000;
/** A part is about a minute: text appears soon, and a failed part is cheap to send again. */
export const PART_SECONDS = 60;
/** A part may be cut this much earlier, at the quietest moment, so a word is rarely split. */
const CUT_WINDOW_SECONDS = 6;

/** Brings a stream of mono samples to 16 kHz, block by block, averaging what falls into each new sample. */
export function downsampler(fromRate: number): (block: Float32Array) => Float32Array {
  if (fromRate < RATE) throw new Error(`Sound at ${fromRate} Hz is not supported`);
  const step = fromRate / RATE;
  let seen = 0;
  let made = 0;
  let sum = 0;
  let count = 0;
  return block => {
    const out: number[] = [];
    for (const sample of block) {
      sum += sample;
      count++;
      seen++;
      if (seen >= (made + 1) * step) {
        out.push(sum / count);
        made++;
        sum = 0;
        count = 0;
      }
    }
    return Float32Array.from(out);
  };
}

/** Where to end the part that starts at `from`: at the end of the sound, or at the quietest tenth of a second near a minute. */
export function cutAt(samples: Float32Array, from = 0): number {
  const latest = from + PART_SECONDS * RATE;
  if (samples.length <= latest) return samples.length;
  const frame = RATE / 10;
  let best = latest;
  let quietest = Infinity;
  for (let start = latest - frame; start >= latest - CUT_WINDOW_SECONDS * RATE; start -= frame) {
    let energy = 0;
    for (let i = start; i < start + frame; i++) energy += samples[i]! * samples[i]!;
    if (energy < quietest) {
      quietest = energy;
      best = start + frame / 2;
    }
  }
  return best;
}

export function wav(samples: Float32Array): Uint8Array {
  const bytes = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const ascii = (at: number, word: string) => [...word].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  ascii(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, RATE, true);
  view.setUint32(28, RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((s, i) => view.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, s)) * 32767), true));
  return bytes;
}

export function base64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** "4:05" */
export const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
