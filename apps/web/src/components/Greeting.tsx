'use client';

import { useEffect, useState } from 'react';
import { greetingFor } from '@/lib/greeting';

// Start's greeting (sketch 1, "Good afternoon, Frank"). The server cannot know the person's time of day, so the page
// arrives saying "Hello" and the browser turns it into the greeting for its own clock: one short line, so nothing
// else on the page moves. Without JavaScript it stays "Hello".
export function Greeting({ name, className }: { name: string | null; className?: string }) {
  const [word, setWord] = useState('Hello');
  useEffect(() => setWord(greetingFor(new Date().getHours())), []);
  return (
    <p className={className} data-testid="start-greeting">
      {word}
      {name ? `, ${name}` : ''}.
    </p>
  );
}
