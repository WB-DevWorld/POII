'use client';

// Last-resort boundary for an error in the root layout itself. It replaces the whole document, so it brings its
// own html and body; the stylesheet and POII's own fonts keep it looking like POII. It has no data-theme: the theme
// cookie is httpOnly and the layout that reads it is what failed, so this one page follows the device's setting.
import { useEffect } from 'react';
import { errorPageShown } from '@/lib/error-page-signal';
import { BrandMark } from '@/components/Icon';
import { TechnicalDetails } from '@/components/TechnicalDetails';
import { pageErrorText } from '@/lib/update-error';
import './globals.css';
// POII's own fonts, as the root layout imports them: this page replaces that layout, so without them it showed in the
// system fonts (ADR-0023 §3).
import './fonts';
import s from './problem.module.css';

export default function GlobalError({ error }: { error: Error & { digest?: string } }) {
  const text = pageErrorText(error);
  // The errors target (ADR-0015): counted in a signed-in person's browser when the server did not see it.
  useEffect(() => errorPageShown(error), [error]);
  return (
    <html lang="en">
      <body>
        {/* The header with POII's mark went with the layout: the mark alone, as decoration, says whose page this is. */}
        <div className={s.mark}>
          <BrandMark />
        </div>
        <main className="page" id="main">
          <section className={`card empty ${s.calm}`} role="alert" data-testid="page-error">
            <h1>{text.title}</h1>
            <p>{text.body}</p>
            <div className="row actions">
              <button type="button" onClick={() => window.location.reload()}>
                Reload the page
              </button>
              <button type="button" className="quiet" onClick={() => window.history.back()}>
                Go back
              </button>
            </div>
            {/* The reference finds this failure in the server's log; quoted when reporting it, not read by people. */}
            <TechnicalDetails testId="page-error-details" rows={[['Reference', error.digest]]} />
          </section>
        </main>
      </body>
    </html>
  );
}
