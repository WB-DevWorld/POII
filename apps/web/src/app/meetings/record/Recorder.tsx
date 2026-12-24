'use client';

import { useEffect, useRef, useState } from 'react';
import type { MeetingProposalsResponse, MeetingRecordingPartResponse, MeetingStatus } from '@poii/contracts';
import { base64, clock, cutAt, downsampler, PART_SECONDS, RATE, wav } from '@/lib/recording';

type Part = { part: number; offsetMs: number; samples: Float32Array };
type Phase = 'ready' | 'recording' | 'sending' | 'stuck' | 'done';
type Meeting = { meetingId: string; title: string; startedAt: string; aiAllowed: boolean };

const PROVIDERS = { openai: 'OpenAI' } as const;
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

class Refused extends Error {
  constructor(message: string, readonly again: boolean) {
    super(message);
  }
}

async function post<T>(url: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  } catch {
    throw new Refused('POII could not be reached.', true);
  }
  const answer = (await response.json().catch(() => null)) as (T & { error?: string; message?: string }) | null;
  if (response.ok && answer) return answer;
  throw new Refused(answer?.message ?? 'POII could not take this part.', response.status >= 500 || answer?.error === 'part_in_progress');
}

/** Records, or reads a recording, cuts it into parts of about a minute and sends them one after another, in order. */
export function Recorder({ recording }: { recording: MeetingStatus['recording'] }) {
  const provider = PROVIDERS[recording.provider!];
  const [phase, setPhase] = useState<Phase>('ready');
  const [problem, setProblem] = useState<string | null>(null);
  const [seconds, setSeconds] = useState(0);
  const [waiting, setWaiting] = useState(0);
  const [heard, setHeard] = useState<{ part: number; text: string }[]>([]);
  const [sourceId, setSourceId] = useState<string | null>(null);
  const [proposed, setProposed] = useState<number | null>(null);

  const meeting = useRef<Meeting | null>(null);
  const queue = useRef<Part[]>([]);
  const made = useRef({ parts: 0, samples: 0 });
  const sending = useRef(false);
  const finished = useRef(false);
  const source = useRef<string | null>(null);
  const stopRecording = useRef<(() => Promise<void>) | null>(null);

  const busy = phase === 'recording' || phase === 'sending' || phase === 'stuck';
  useEffect(() => {
    if (!busy) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [busy]);
  // The microphone never outlives the page.
  useEffect(() => () => void stopRecording.current?.(), []);

  const add = (samples: Float32Array) => {
    if (!samples.length) return;
    queue.current.push({ part: ++made.current.parts, offsetMs: Math.round((made.current.samples / RATE) * 1000), samples });
    made.current.samples += samples.length;
    setWaiting(queue.current.length);
    void send();
  };

  const send = async () => {
    if (sending.current) return;
    sending.current = true;
    try {
      while (queue.current.length) {
        const next = queue.current[0]!;
        const body = {
          ...meeting.current!, part: next.part, offsetMs: next.offsetMs, audioBase64: base64(wav(next.samples)),
          noticeGiven: true, provider: recording.provider,
        };
        const answer = await withRetries(() => post<MeetingRecordingPartResponse>('/api/meetings/parts', body));
        queue.current.shift();
        setWaiting(queue.current.length);
        source.current = answer.sourceId;
        setSourceId(answer.sourceId);
        setHeard(all => [...all, { part: answer.part, text: answer.text }]);
      }
      if (finished.current) {
        if (source.current) {
          const id = source.current;
          setProposed((await withRetries(() => post<MeetingProposalsResponse>(`/api/meetings/${id}/proposals`))).proposed);
        }
        setPhase('done');
      }
    } catch (error) {
      // What is recorded stays in this page and can be sent again; recording stops, so nothing more is spent or lost.
      setProblem(`${(error as Error).message} What was not sent is still here, as long as this page stays open.`);
      if (stopRecording.current) await stopRecording.current();
      setPhase('stuck');
    } finally {
      sending.current = false;
    }
  };

  const begin = (form: HTMLFormElement, startedAt: string) => {
    const fd = new FormData(form);
    meeting.current = {
      meetingId: crypto.randomUUID(), title: String(fd.get('title')).trim(), startedAt, aiAllowed: fd.get('neverSendToAi') !== 'on',
    };
    setProblem(null);
  };

  const record = async (form: HTMLFormElement) => {
    const streams: MediaStream[] = [];
    let context: AudioContext | null = null;
    const release = () => {
      streams.forEach(stream => stream.getTracks().forEach(track => track.stop()));
      void context?.close();
    };
    try {
      if (new FormData(form).get('shareSound') === 'on') {
        const shared = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
        streams.push(shared);
        if (!shared.getAudioTracks().length) throw new Error('No sound was shared. Choose the meeting’s tab and tick “Share tab audio”.');
      }
      streams.push(await navigator.mediaDevices.getUserMedia({ audio: true }));
      context = new AudioContext();
      await context.audioWorklet.addModule('/meeting-recorder.js');
    } catch (error) {
      release();
      const name = (error as Error).name;
      setProblem(name === 'NotAllowedError' ? 'The browser was not allowed to record. Allow the microphone for this page, then start again.'
        : name === 'NotFoundError' ? 'No microphone was found.' : (error as Error).message);
      return;
    }
    const node = new AudioWorkletNode(context, 'meeting-recorder', { numberOfOutputs: 1 });
    streams.forEach(stream => context!.createMediaStreamSource(new MediaStream(stream.getAudioTracks())).connect(node));
    node.connect(context.destination); // Silent: the recorder writes no output. Some browsers only run what is connected.
    const to16k = downsampler(context.sampleRate);
    let held = new Float32Array(0);
    let total = 0;
    let ended: () => void = () => {};
    const flushed = new Promise<void>(resolve => { ended = resolve; });
    node.port.onmessage = ({ data }: MessageEvent<{ samples: Float32Array; last: boolean }>) => {
      const samples = to16k(data.samples);
      const joined = new Float32Array(held.length + samples.length);
      joined.set(held);
      joined.set(samples, held.length);
      held = joined;
      total += samples.length;
      setSeconds(Math.floor(total / RATE));
      if (data.last) {
        add(held);
        ended();
      } else if (held.length > PART_SECONDS * RATE) {
        const cut = cutAt(held);
        add(held.slice(0, cut));
        held = held.slice(cut);
      }
      if (!data.last && total / RATE >= recording.maxMinutes * 60) stop();
    };
    begin(form, new Date().toISOString());
    stopRecording.current = async () => {
      stopRecording.current = null;
      node.port.postMessage('stop');
      await Promise.race([flushed, wait(2000)]);
      release();
    };
    // The microphone was unplugged, or sharing was stopped in the browser's own bar.
    streams.forEach(stream => stream.getAudioTracks().forEach(track => track.addEventListener('ended', stop)));
    setPhase('recording');
  };

  const stop = () => {
    if (!stopRecording.current) return;
    setPhase('sending');
    void stopRecording.current().then(() => {
      finished.current = true;
      return send();
    });
  };

  const useFile = async (form: HTMLFormElement, file: File) => {
    let samples: Float32Array;
    setPhase('sending');
    try {
      const sound = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(await file.arrayBuffer());
      if (sound.duration > recording.maxMinutes * 60) {
        setProblem(`This recording is ${Math.ceil(sound.duration / 60)} minutes long. The limit is ${recording.maxMinutes} minutes.`);
        setPhase('ready');
        return;
      }
      samples = sound.getChannelData(0).slice();
      for (let c = 1; c < sound.numberOfChannels; c++) sound.getChannelData(c).forEach((v, i) => { samples[i]! += v; });
      if (sound.numberOfChannels > 1) samples = samples.map(v => v / sound.numberOfChannels);
    } catch {
      setProblem('The browser could not read this recording. Try an MP3, M4A, WAV or WebM file.');
      setPhase('ready');
      return;
    }
    const typed = String(new FormData(form).get('startedAt'));
    begin(form, typed ? new Date(typed).toISOString() : new Date(file.lastModified).toISOString());
    setSeconds(Math.floor(samples.length / RATE));
    finished.current = true;
    for (let from = 0; from < samples.length;) {
      const to = cutAt(samples, from);
      add(samples.slice(from, to));
      from = to;
    }
  };

  const again = () => {
    setProblem(null);
    finished.current = true;
    setPhase('sending');
    void send();
  };

  return (
    <div data-testid="recorder" data-phase={phase}>
      {problem ? <p className="notice danger" role="alert" data-testid="recorder-problem">{problem}</p> : null}
      {phase === 'ready' ? (
        <form
          className="card stack"
          aria-label="Record a meeting"
          onSubmit={event => {
            event.preventDefault();
            const form = event.currentTarget;
            const file = new FormData(form).get('file');
            if (file instanceof File && file.size) void useFile(form, file);
            else void record(form);
          }}
        >
          <div className="notice warn" data-testid="recording-notice">
            <p>
              <strong>Tell everyone before you record.</strong> In many places recording people without their agreement is against the law.
            </p>
            <p>
              The sound goes to {provider} to be turned into text ({recording.model}, about ${recording.usdPerHour!.toFixed(2)} an hour, within
              your AI spending limits). POII does not keep the sound. The text can be wrong and does not say who spoke.
            </p>
          </div>
          <label htmlFor="rec-title">Title</label>
          <input id="rec-title" name="title" required maxLength={400} />
          <label htmlFor="rec-file">A recording you already have (leave empty to record now)</label>
          <input id="rec-file" name="file" type="file" accept="audio/*,video/mp4,video/webm" />
          <label htmlFor="rec-started">When that recording started, in your time (optional)</label>
          <input id="rec-started" name="startedAt" type="datetime-local" aria-describedby="rec-started-hint" />
          <p className="hint" id="rec-started-hint">Left empty, POII uses the date of the file.</p>
          <label className="check">
            <input type="checkbox" name="shareSound" /> Also record the sound of a browser tab, for an online meeting
          </label>
          <label className="check">
            <input type="checkbox" name="neverSendToAi" /> Never send the finished text to AI
          </label>
          <label className="check">
            <input type="checkbox" name="noticeGiven" required /> Everyone in this meeting knows it is recorded and that the sound goes to {provider}
          </label>
          <div className="row actions">
            <button type="submit">Start</button>
          </div>
        </form>
      ) : (
        <div className="card">
          <p role="status" data-testid="recorder-state">
            {phase === 'recording' ? 'Recording.'
              : phase === 'sending' ? 'Turning the recording into text. Keep this page open.'
              : phase === 'stuck' ? 'Stopped before everything was turned into text.'
              : !sourceId ? 'Nothing was recorded.'
              : proposed ? `Saved. ${proposed === 1 ? 'One possible decision waits' : `${proposed} possible decisions wait`} for your review.`
              : 'Saved. No sentence was worded as a decision.'}
          </p>
          <p className="hint">Length {clock(seconds)}{waiting ? `, ${waiting} ${waiting === 1 ? 'part' : 'parts'} still to be turned into text` : ''}</p>
          <div className="row actions">
            {phase === 'recording' ? <button type="button" onClick={stop}>Stop and save</button> : null}
            {phase === 'stuck' ? <button type="button" onClick={again}>Send the rest again</button> : null}
            {(phase === 'done' || phase === 'stuck') && sourceId ? <a className="button secondary" href={`/sources/${sourceId}/read`}>Read the meeting</a> : null}
            {phase === 'done' && proposed ? <a className="button secondary" href="/records?reviewState=candidate">Review the decisions</a> : null}
          </div>
          {heard.length ? (
            <div data-testid="recorder-text">
              <h2>What was heard</h2>
              {heard.map(h => <p key={h.part}>{h.text || 'No speech in this part.'}</p>)}
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}

async function withRetries<T>(call: () => Promise<T>): Promise<T> {
  for (let tries = 1; ; tries++) {
    try {
      return await call();
    } catch (error) {
      if (tries === 4 || !(error instanceof Refused && error.again)) throw error;
      await wait(tries * 3000);
    }
  }
}
