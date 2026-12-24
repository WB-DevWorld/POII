'use client';

import { type RefObject, useEffect, useState } from 'react';

/**
 * Copies a link made to be sent on (an invitation, a share link), or a value shown once (an assistant's client ID and
 * secret). Drawn only once scripts run: without them there is nothing to copy with, and the read-only field beside it
 * can be selected and copied by hand. `label` names what it copies; "Copy the link" unless given.
 */
export function CopyButton({ text, field, testId, label = 'Copy the link' }: { text: string; field: RefObject<HTMLInputElement | HTMLTextAreaElement | null>; testId: string; label?: string }) {
  const [ready, setReady] = useState(false);
  const [copied, setCopied] = useState(false);
  useEffect(() => setReady(true), []);
  if (!ready) return null;
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      // No clipboard here (an insecure page, or the browser said no): select the link, so a copy shortcut takes it.
      field.current?.select();
    }
  }
  return (
    <button type="button" className="secondary" onClick={copy} data-testid={testId}>
      {copied ? 'Copied' : label}
    </button>
  );
}
