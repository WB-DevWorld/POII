// Loading states for the main routes (ADR-0015 §7 "Pages show loading states"). Next shows a route's loading.tsx
// while its page waits for the API. Each skeleton repeats what is fixed about the page (its heading row and its
// action buttons, at the same place and size) and draws grey blocks for what is still coming, so nothing jumps
// when the content arrives. One status line says what is loading, for screen readers; the blocks are hidden from
// them. No inline styles: the sizes come from globals.css (section 8).
import type { ReactNode } from 'react';

function Blocks({ children }: { children: ReactNode }) {
  return <div aria-hidden="true">{children}</div>;
}

export function LoadingPage({ what, children }: { what: string; children: ReactNode }) {
  return (
    <section className="loading-page" aria-busy="true" data-testid="loading">
      <p className="visually-hidden" role="status">Loading {what}…</p>
      {children}
    </section>
  );
}

/** A list page: its real heading (and its action, when it has one), then lines, a filter bar and rows. */
export function ListSkeleton({ title, what, action, rows = 6 }: { title: string; what: string; action?: ReactNode; rows?: number }) {
  return (
    <LoadingPage what={what}>
      {action ? (
        <div className="row spread">
          <h1>{title}</h1>
          {action}
        </div>
      ) : (
        <h1>{title}</h1>
      )}
      <Blocks>
        <span className="skeleton skeleton-line" />
        <span className="skeleton skeleton-line short" />
        <span className="skeleton skeleton-row" />
        {Array.from({ length: rows }, (_, i) => (
          <span key={i} className="skeleton skeleton-row" />
        ))}
      </Blocks>
    </LoadingPage>
  );
}

/** One item (a source or a record): the way back, then a title whose words are not known yet, tags and text. */
export function ItemSkeleton({ back, what }: { back: { href: string; label: string }; what: string }) {
  return (
    <LoadingPage what={what}>
      <p className="crumbs">
        <a href={back.href}>{back.label}</a>
      </p>
      <Blocks>
        <span className="skeleton skeleton-title" />
        <span className="skeleton skeleton-tags" />
        <span className="skeleton skeleton-line" />
        <span className="skeleton skeleton-line short" />
        <span className="skeleton skeleton-block" />
        <span className="skeleton skeleton-row" />
        <span className="skeleton skeleton-row" />
      </Blocks>
    </LoadingPage>
  );
}
