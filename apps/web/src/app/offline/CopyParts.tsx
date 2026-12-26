import { encodeMeta, OFFLINE_META_NAME, type CopyMeta, type NotKept } from '@/lib/offline-store';
import { formatTime } from '@/lib/format';
import p from '../problem.module.css';
import s from './offline.module.css';

// The parts every offline copy shares (ADR-0015 §10): the `<meta>` the service worker reads before it keeps anything,
// the line that says this is a copy, and the page shown instead of a copy when an item is not kept.

/**
 * What the service worker reads, and the only thing it trusts: "keep" with the item, the person and what the copy was
 * made from, or "not kept" with the reason. A page without it is never kept. Encoded, so it is plain ASCII.
 */
export function CopyMetaTag({ meta }: { meta: CopyMeta }) {
  return <meta name={OFFLINE_META_NAME} content={encodeMeta(meta)} />;
}

/** The line at the top of a copy. It is read offline, from the device, so it says when it was made. */
export function CopyNotice({ savedAt }: { savedAt: string }) {
  return (
    <p className={`notice ${s.copy}`} role="note" data-testid="offline-copy-notice">
      <strong>Copy kept on this device</strong>, made {formatTime(savedAt)}. It may be out of date. Anything you change needs a connection to POII.{' '}
      <a href="/offline">Everything kept on this device</a>
    </p>
  );
}

const NOT_KEPT: Record<NotKept, string> = {
  never_send: 'This item is never sent to AI, and what is never sent to AI is never kept on a device either.',
  too_long: 'This item is too long to keep on this device.',
  unavailable: 'POII could not make an offline copy of this item right now.',
};

/** Shown instead of a copy: says why, and shows nothing of the item. */
export function NotKeptPage({ item, reason }: { item: string; reason: NotKept }) {
  return (
    <section className={`card empty ${p.calm}`} data-testid="offline-not-kept" data-reason={reason}>
      <CopyMetaTag meta={{ v: 1, keep: false, item, reason }} />
      <h1>Not kept for reading offline</h1>
      <p>{NOT_KEPT[reason]}</p>
      <p>
        <a className="link" href="/offline">Everything kept on this device</a>
      </p>
    </section>
  );
}
