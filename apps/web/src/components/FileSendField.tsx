'use client';

import { useEffect, useRef, useState } from 'react';
import { startFileBringInAction } from '@/app/actions';
import { sendFile, UploadProblem, type UploadProgress } from '@/lib/uploader';
import { keptFileKind } from '@/lib/upload';
import { FilePick } from './FilePick';
import f from './FileSendField.module.css';

// ADR-0025 §9 and ADR-0017: the file field of "Add a source" and "Add a revision". Without JavaScript it is a plain file
// field and the form posts the file whole (up to the form's 64 MB limit; app/actions.ts brings it in). With
// JavaScript, a file POII keeps as a file (a PDF, an office file, a picture: lib/upload.ts keptFileKind, from its first
// bytes) goes up in resumable parts with progress, as the import library's files do (lib/uploader.ts), and only the
// last step, starting the job that reads it, goes through a server action. Text files are left to the form.
//
// The form's own send is stopped at the window, before React or the draft keeper hears of it, only for such a file.

const HEAD = 4096;

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

const deps = {
  fetch: (input: RequestInfo | URL, init?: RequestInit) => fetch(input, init),
  storage: null as Storage | null,
  sleep: (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)),
  online: () => (navigator.onLine ? Promise.resolve() : new Promise<void>(resolve => window.addEventListener('online', () => resolve(), { once: true }))),
};

const text = (fd: FormData, name: string) => {
  const value = fd.get(name);
  return typeof value === 'string' ? value : '';
};

export function FileSendField({
  id, name, accept, sourceId, describedBy,
}: {
  id: string;
  name: string;
  accept: string;
  /** A new version of this source, which is a file; a new source when left out. */
  sourceId?: string;
  describedBy?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  /** Whether the chosen file is one POII keeps as a file: worked out from its first bytes when it is chosen. */
  const kept = useRef<Promise<boolean> | null>(null);
  /** The next send is the form's own (a text file, after waiting to know what it is). */
  const pass = useRef(false);
  const busy = useRef(false);
  const [progress, setProgress] = useState<UploadProgress | null>(null);
  const [said, setSaid] = useState<{ text: string; problem: boolean } | null>(null);

  const choose = () => {
    const file = input.current?.files?.[0];
    setSaid(null);
    setProgress(null);
    kept.current = file
      ? file
          .slice(0, HEAD)
          .arrayBuffer()
          .then(buffer => keptFileKind(new Uint8Array(buffer)) !== null, () => false)
      : null;
  };

  useEffect(() => {
    const field = input.current;
    const form = field?.form;
    if (!field || !form) return;

    const send = async (file: File) => {
      busy.current = true;
      field.disabled = true;
      const values = new FormData(form);
      try {
        setSaid({ text: `Sending ${file.name}`, problem: false });
        const uploadId = await sendFile(file, { ...deps, storage: storage() }, setProgress);
        setSaid({ text: 'Received. Starting to read the file…', problem: false });
        const started = await startFileBringInAction({
          uploadId,
          title: text(values, 'title'),
          neverSendToAi: values.get('neverSendToAi') === 'on',
          sourceId,
          note: text(values, 'note'),
          // Added from a project's page (its form's hidden field): the job files the new source there.
          projectId: sourceId ? undefined : text(values, 'projectId') || undefined,
        });
        if (started.ok) {
          window.location.assign(started.href);
          return;
        }
        setSaid({ text: started.problem.message, problem: true });
      } catch (error) {
        setSaid({ text: error instanceof UploadProblem ? error.message : 'The upload stopped. Send the form again to continue where it stopped.', problem: true });
      } finally {
        busy.current = false;
        field.disabled = false;
      }
    };

    const onSubmit = (event: SubmitEvent) => {
      if (event.target !== form) return;
      if (pass.current) {
        pass.current = false;
        return;
      }
      const file = field.files?.[0];
      const known = kept.current;
      if (!file || !known) return;
      // The form does not go as it is: the answer to "is it kept as a file?" decides how it goes.
      event.preventDefault();
      event.stopImmediatePropagation();
      if (busy.current) return;
      const submitter = event.submitter;
      void known.then(isKept => {
        if (isKept) return send(file);
        // Sent again from a task of its own: while the browser is still dispatching this submit event (and a promise
        // already settled resolves within it), a form ignores a new submission.
        setTimeout(() => {
          pass.current = true;
          form.requestSubmit(submitter instanceof HTMLButtonElement || submitter instanceof HTMLInputElement ? submitter : undefined);
        }, 0);
      });
    };
    window.addEventListener('submit', onSubmit, true);
    return () => window.removeEventListener('submit', onSubmit, true);
  }, [sourceId]);

  return (
    <>
      <FilePick words="Choose a file, or drop one on the box.">
        <input ref={input} id={id} name={name} type="file" accept={accept} onChange={choose} aria-describedby={describedBy} />
      </FilePick>
      {said ? (
        <div className={f.sending} data-testid="file-send">
          {progress && !said.problem ? (
            <progress max={progress.totalBytes || 1} value={progress.sentBytes} aria-label={progress.message} />
          ) : null}
          <p role={said.problem ? 'alert' : 'status'} className={said.problem ? f.problem : f.status} data-testid="file-send-status">
            {said.problem ? said.text : progress && progress.phase !== 'done' ? `${said.text}: ${progress.message}` : said.text}
          </p>
        </div>
      ) : null}
    </>
  );
}
