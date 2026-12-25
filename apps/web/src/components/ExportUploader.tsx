'use client';

import { useRef, useState } from 'react';
import { useEarlyFiles } from '@/lib/early-files';
import { sendFile, UploadProblem, type FileLike, type UploadProgress } from '@/lib/uploader';
import { FilePick } from './FilePick';
import styles from './ExportUploader.module.css';

// ADR-0015 §4: bring in a full export or many files. Each file is sent in parts and kept unchanged; a dropped
// connection or a closed tab costs nothing already sent (start again with the same file to continue). When every
// file has arrived, POII reads them into a library batch, and nothing is imported until you choose.

type Row = { name: string; size: number; progress: UploadProgress | null; problem: string | null; done: boolean };

const sizeLabel = (bytes: number) =>
  bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : bytes >= 1024 ** 2 ? `${(bytes / 1024 ** 2).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;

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

/** `accept`: what the file picker suggests (lib/file-parts.ts LIBRARY_ACCEPT, passed by the page so this bundle stays small). */
export function ExportUploader({ accept }: { accept: string }) {
  const [files, setFiles] = useState<FileLike[]>([]);
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const stop = useRef<AbortController | null>(null);

  const choose = (list: FileList | null) => {
    const chosen = list ? Array.from(list) : [];
    setFiles(chosen);
    setRows(chosen.map(f => ({ name: f.name, size: f.size, progress: null, problem: null, done: false })));
    setStatus('');
  };
  const input = useEarlyFiles(choose);

  const update = (i: number, patch: Partial<Row>) => setRows(rs => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  const start = async () => {
    if (!files.length || busy) return;
    setBusy(true);
    const controller = new AbortController();
    stop.current = controller;
    const uploadIds: string[] = [];
    try {
      for (const [i, file] of files.entries()) {
        update(i, { problem: null });
        setStatus(`Sending ${file.name}`);
        try {
          uploadIds.push(await sendFile(file, { ...deps, storage: storage() }, p => update(i, { progress: p }), controller.signal));
          update(i, { done: true });
        } catch (error) {
          update(i, { problem: error instanceof UploadProblem ? error.message : 'The upload stopped. Start again to continue where it stopped.' });
          setStatus('Not every file arrived. Start again to continue; parts already sent are kept.');
          return;
        }
      }
      setStatus('Every file arrived. Reading them into the library…');
      const r = await fetch('/api/import-batches', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ uploadIds }) });
      const body = (await r.json().catch(() => null)) as { id?: string; message?: string } | null;
      if (!r.ok || !body?.id) {
        setStatus(body?.message ?? 'POII could not start reading the files. Try again.');
        return;
      }
      window.location.assign(`/imports/library/${body.id}`);
    } finally {
      setBusy(false);
      stop.current = null;
    }
  };

  return (
    <div className={`card ${styles.uploader}`} data-testid="export-uploader">
      <label htmlFor="export-files">Choose the export, or the files</label>
      <FilePick words="Choose them, or drop them on the box. Large files go up in parts.">
        <input
          id="export-files"
          type="file"
          ref={input}
          multiple
          accept={accept}
          onChange={e => choose(e.currentTarget.files)}
          disabled={busy}
        />
      </FilePick>
      {rows.length ? (
        <ul className={styles.files} data-testid="upload-files">
          {rows.map(row => (
            <li key={row.name}>
              <span className={styles.name}>{row.name}</span>
              <span className={styles.size}>{sizeLabel(row.size)}</span>
              <progress
                max={row.size || 1}
                value={row.done ? row.size : row.progress?.sentBytes ?? 0}
                aria-label={`${row.name}: ${row.done ? 'received' : row.progress?.message ?? 'waiting'}`}
              />
              <span className={styles.state} data-testid="upload-state">
                {row.problem ?? (row.done ? 'Received' : row.progress?.message ?? 'Waiting')}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      <div className={styles.actions}>
        <button type="button" onClick={start} disabled={!files.length || busy} data-testid="upload-start">
          {busy ? 'Sending…' : 'Upload and read'}
        </button>
        {busy ? (
          <button type="button" className="secondary" onClick={() => stop.current?.abort()}>
            Stop
          </button>
        ) : null}
      </div>
      <p role="status" aria-live="polite" className={styles.status} data-testid="upload-status">
        {status}
      </p>
    </div>
  );
}
