// ADR-0029: sound in the browser becomes 16 kHz mono WAV parts. Pure; nothing mocked.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { base64, clock, cutAt, downsampler, PART_SECONDS, RATE, wav } from '../src/lib/recording';

test('sound at 44.1 and 48 kHz comes out at 16 kHz, whatever the size of the blocks', () => {
  for (const rate of [16_000, 44_100, 48_000]) {
    const convert = downsampler(rate);
    let made = 0;
    let given = 0;
    while (given < rate * 3) {
      const size = Math.min(4096, rate * 3 - given);
      const out = convert(new Float32Array(size).fill(0.5));
      assert.ok(out.every(v => v === 0.5));
      made += out.length;
      given += size;
    }
    assert.ok(Math.abs(made - RATE * 3) <= 1, `${rate}: ${made}`);
  }
  assert.throws(() => downsampler(8_000));
});

test('a part ends at the quietest moment near a minute, and the parts together are the whole sound', () => {
  const samples = new Float32Array(RATE * 150).fill(0.4);
  const quiet = RATE * 57;
  samples.fill(0, quiet, quiet + RATE / 2);
  const first = cutAt(samples);
  assert.ok(first >= quiet && first <= quiet + RATE / 2, String(first));
  let from = 0;
  let parts = 0;
  while (from < samples.length) {
    const to = cutAt(samples, from);
    assert.ok(to > from && to - from <= PART_SECONDS * RATE);
    from = to;
    parts++;
  }
  assert.equal(from, samples.length);
  assert.equal(parts, 3);
});

test('a WAV part has the header the API reads, clips loud samples and survives base64', () => {
  const bytes = wav(Float32Array.from([0, 1, -1, 2]));
  const view = new DataView(bytes.buffer);
  assert.equal(bytes.length, 44 + 8);
  assert.equal(new TextDecoder().decode(bytes.subarray(0, 4)), 'RIFF');
  assert.equal(view.getUint32(24, true), 16_000);
  assert.deepEqual([44, 46, 48, 50].map(at => view.getInt16(at, true)), [0, 32767, -32767, 32767]);
  assert.deepEqual(new Uint8Array(Buffer.from(base64(bytes), 'base64')), bytes);
  assert.equal(clock(245), '4:05');
});

test('the browser and the API agree on the sample rate and the length of a part', async () => {
  const contracts = await import('@poii/contracts');
  assert.equal(RATE, contracts.MEETING_AUDIO_SAMPLE_RATE);
  assert.ok(PART_SECONDS <= contracts.MEETING_AUDIO_MAX_PART_SECONDS);
});
