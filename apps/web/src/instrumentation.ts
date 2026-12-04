// Next.js instrumentation (ADR-0015 §8 error tracking, and the errors target). Next calls onRequestError for every
// server-side error of a page, route handler, server action or the proxy. Two things happen with it:
// - error tracking: only the method and Next's route template (`/sources/[id]`) are passed on, with the error, to
//   lib/error-tracking.ts, which reports from an allowlist and sends nothing while POII_ERROR_TRACKING_DSN is unset;
// - error counts: only Next's route type and route template, and the request's POII session cookie, are passed on to
//   lib/error-tracking-counts.ts, which adds one to the API's count of the web app's server errors for a signed-in
//   person (never the error, the path, the query or any other header).
// Neither reads the request's path or query.
import type { Instrumentation } from 'next';

export async function register(): Promise<void> {
  // At start, so a bad setting is logged once when the server comes up rather than at the first error.
  if (process.env.NEXT_RUNTIME === 'nodejs') (await import('./lib/error-tracking')).webReporter();
}

export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  try {
    const { reportRequestError } = await import('./lib/error-tracking');
    reportRequestError(error, { method: request.method, routePath: context.routePath, routeType: context.routeType });
  } catch {
    // Reporting must never add an error of its own.
  }
  try {
    const { countRequestError } = await import('./lib/error-tracking-counts');
    countRequestError({ routePath: context.routePath, routeType: context.routeType }, request.headers);
  } catch {
    // Nor counting.
  }
};
