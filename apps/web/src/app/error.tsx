'use client';

// Error boundary for every page under the root layout. The site header and the menu stay; only the page body is
// replaced. Without this file Next shows its built-in "This page couldn't load", which does not say why.
import { useEffect } from 'react';
import { errorPageShown } from '@/lib/error-page-signal';
import { TechnicalDetails } from '@/components/TechnicalDetails';
import { pageErrorText } from '@/lib/update-error';
import s from './problem.module.css';

export default function PageError({ error }: { error: Error & { digest?: string } }) {
  const text = pageErrorText(error);
  // The errors target (ADR-0015): counted in a signed-in person's browser when the server did not see it.
  useEffect(() => errorPageShown(error), [error]);
  return (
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
  );
}
