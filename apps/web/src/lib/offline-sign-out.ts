// Nothing remains after sign-out (ADR-0015 §10, offline reading). Every sign-out ends on the sign-in page with
// `?signedOut=…` (app/signin/actions.ts, app/account/actions.ts). Its response tells the browser to drop everything
// POII keeps in it: Clear-Site-Data "storage" removes Cache Storage (the copies kept for reading offline and the
// shell), IndexedDB, localStorage (ids of unfinished uploads included) and the service worker itself, which the next
// page registers again. Safari has it since 17 (iOS 17), Chrome since 61, Firefox since 63.
//
// It is one of three layers, because a header alone is not enough: an older iPhone ignores it, and Next answers a
// sign-out made with JavaScript inside the action's own response (it copies this header onto it, but how a browser
// treats it on a fetch is its own choice). The sign-in page also clears the store from the page
// (app/offline/ClearOfflineStore.tsx), and the worker drops another person's copies on its own (public/sw.js).
//
// - "storage" only: "cookies" would end sessions of other apps on sibling hosts, and Chrome documents that "cache"
//   can hang a tab for seconds (pages are no-store anyway).
// - Only for a same-origin request: a link from another site to /signin?signedOut=1 must not wipe a person's device.

export const SIGNED_OUT_CLEAR_SITE_DATA = '"storage"';

/** The next.config.ts header rule: /signin with a `signedOut` query, asked for from POII itself. */
export const SIGNED_OUT_HEADER_RULE = {
  source: '/signin',
  has: [
    { type: 'query' as const, key: 'signedOut' },
    { type: 'header' as const, key: 'sec-fetch-site', value: 'same-origin' },
  ],
  headers: [{ key: 'Clear-Site-Data', value: SIGNED_OUT_CLEAR_SITE_DATA }],
};
