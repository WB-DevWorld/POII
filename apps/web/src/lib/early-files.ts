'use client';

import { useEffect, useRef, type RefObject } from 'react';

/**
 * A file chosen before the page's script is ready stays in the input, but its change event has already gone by, and
 * React does not send it again. Put the returned ref on a file input that works through onChange: once the script is
 * ready, `take` gets the files that were already chosen.
 */
export function useEarlyFiles(take: (files: FileList) => void): RefObject<HTMLInputElement | null> {
  const input = useRef<HTMLInputElement>(null);
  const latest = useRef(take);
  useEffect(() => {
    const files = input.current?.files;
    if (files?.length) latest.current(files);
  }, []);
  return input;
}
