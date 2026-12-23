// ADR-0029: reading other tools' transcripts, the stored text and the decision wording. Pure; every name is invented.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { decisionSentences } from '../src/domain/meeting-transcript/decisions.js';
import { parseTranscript } from '../src/domain/meeting-transcript/parse.js';
import { renderMeeting } from '../src/domain/meeting-transcript/render.js';
import { readingLayout } from '../src/domain/reading-layout.js';

const vtt = readFileSync(new URL('../../../fixtures/meetings/lanternfish.vtt', import.meta.url), 'utf8');

test('WebVTT with voice tags: speakers, times, and cues of one speaker joined', () => {
  const { format, utterances } = parseTranscript(vtt);
  assert.equal(format, 'webvtt');
  assert.deepEqual(utterances.map(u => [u.speaker, u.offsetMs]), [['Dana Reed', 1000], ['Kofi Mensah', 10_000]]);
  assert.equal(utterances[0]!.text, 'We looked at both warehouses. We decided to keep the Lanternfish stock in Accra until March.');
});

test('Zoom VTT, SRT, Otter, Zoom captions, name lines and plain text', () => {
  const read = (t: string) => parseTranscript(t);
  assert.deepEqual(read('WEBVTT\r\n\r\n1\r\n00:00:02.000 --> 00:00:03.000\r\nDana Reed: Hello &amp; welcome\r\n').utterances,
    [{ speaker: 'Dana Reed', offsetMs: 2000, text: 'Hello & welcome' }]);
  assert.deepEqual(read('1\n00:01:02,500 --> 00:01:04,000\nNo name here\n'), { format: 'srt', utterances: [{ speaker: null, offsetMs: 62_500, text: 'No name here' }] });
  assert.deepEqual(read('Speaker 1  0:03\nHello there.\n\nDana Reed  1:02:03\nHi.\nHow are you?\n').utterances, [
    { speaker: 'Speaker 1', offsetMs: 3000, text: 'Hello there.' }, { speaker: 'Dana Reed', offsetMs: 3_723_000, text: 'Hi. How are you?' }]);
  assert.deepEqual(read('[Dana Reed] 10:02:33\nHello\n\n[Kofi] 10:02:40\nHi\n').utterances.map(u => [u.speaker, u.offsetMs]), [['Dana Reed', 0], ['Kofi', 7000]]);
  assert.deepEqual(read('Me: See https://poii.example: fine\nThem: Yes').utterances.map(u => u.speaker), ['Me', 'Them']);
  assert.deepEqual(read('[00:01:23] Élodie: Oui\n[00:01:30] Kofi: Yes').utterances.map(u => [u.speaker, u.offsetMs]), [['Élodie', 83_000], ['Kofi', 90_000]]);
  const notes = read('Note: only one label.\n\nA second paragraph.');
  assert.equal(notes.format, 'plain');
  assert.deepEqual(notes.utterances.map(u => u.speaker), [null, null]);
  assert.deepEqual(read(' \n\n').utterances, []);
});

test('the stored text reads as a conversation, and nothing said can forge a speaker', () => {
  const text = renderMeeting('Stock\nreview', 'About.', parseTranscript(vtt).utterances, '2026-03-02T09:00:00Z');
  const layout = readingLayout(text);
  assert.equal(layout.kind, 'conversation');
  const said = layout.blocks.filter(b => b.type === 'message');
  assert.deepEqual(said.map(b => [b.role, b.speaker, b.at]), [
    ['user', 'Dana Reed, at 0:01', '2026-03-02T09:00:01.000Z'], ['user', 'Kofi Mensah, at 0:10', '2026-03-02T09:00:10.000Z']]);
  assert.match(renderMeeting('T', 'A', [{ speaker: null, offsetMs: 5000, text: 'x' }], null), /· Speaker not named, at 0:05 · time unknown/);
});

test('decision wording is found at its exact characters; questions and denials are not', () => {
  const text = renderMeeting('T', 'A', parseTranscript(vtt).utterances, null);
  const found = decisionSentences(text);
  assert.deepEqual(found.map(f => f.text), ['We decided to keep the Lanternfish stock in Accra until March.', 'Let\'s go with 9.50 for now.']);
  for (const f of found) assert.equal(text.slice(f.startChar, f.endChar), f.text);
  const words = (t: string) => decisionSentences(renderMeeting('T', 'A', [{ speaker: 'D', offsetMs: null, text: t }], null)).length;
  for (const yes of ['Decision: ship on Friday.', 'We’ve agreed on the blue one', 'The final decision is to wait.', 'OK, we\'re going with Accra.', 'The team has decided that we wait.']) assert.equal(words(yes), 1, yes);
  for (const no of ['We never agreed to that.', 'If we decided to stop, we would say.', 'What is the decision here?', 'The decision is still pending today.', 'I went to the shop.', 'We need to decide on this soon.']) assert.equal(words(no), 0, no);
});
