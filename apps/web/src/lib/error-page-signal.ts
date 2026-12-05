// The error pages (app/error.tsx, app/global-error.tsx) tell the error counts of a signed-in person's browser
// (lib/error-tracking-counts-browser.ts) that they are shown, and only whether the server raised the error: such an
// error carries Next's digest, and the web server has counted it already. Nothing else of the error is passed on.
// Kept apart and tiny because every page loads the error pages. On a page without the menu the counts never start, so
// what is said here stays in the browser; an error page shown while a page hydrates speaks before the counts have
// started, so up to four signals wait for them.
type Listener = (fromServer: boolean) => void;

let listener: Listener | null = null;
const waiting: boolean[] = [];

/** Called by an error page when it is shown. */
export function errorPageShown(error: unknown): void {
  let fromServer = false;
  try {
    const digest = (error as { digest?: unknown } | null)?.digest;
    fromServer = typeof digest === 'string' && digest !== '';
  } catch {
    // A getter that throws: taken as raised here.
  }
  if (listener) listener(fromServer);
  else if (waiting.length < 4) waiting.push(fromServer);
}

/** The counts listen from now on (replacing an earlier listener), and hear what waited for them. */
export function onErrorPage(next: Listener): void {
  listener = next;
  for (const fromServer of waiting.splice(0)) next(fromServer);
}
