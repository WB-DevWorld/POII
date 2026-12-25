'use client';

// Inline SVG icons drawn for POII: no icon font, no download, nothing the Content-Security-Policy has to allow.
// Every icon is decorative (aria-hidden): the word next to it, or a visually hidden one, names the control.
// Strokes use currentColor, so an icon follows the text colour, the dark theme and forced colours.
// Line icons with a 1.6 px stroke (ADR-0023 §3): the stylesheet sets it once for every icon (.icon takes --icon-stroke in
// globals.css); the attribute below is the same value, for a page drawn before its stylesheet arrives. The round ends
// and corners are the stylesheet's alone: a page holds some thirty icons, and each attribute is sent with every one.
//
// A client component, so the server's component stream (Flight) never carries an icon's <path> elements. When a long
// page's stream is split, a split inside an <svg> streams the rest in a hidden <svg style="display:none"> holder,
// an inline style the Content-Security-Policy refuses. As a client component an icon is one element in the stream,
// and its paths are drawn by the HTML renderer.
import type { ReactNode } from 'react';

const PATHS = {
  start: <path d="M3.5 10.5 12 3.5l8.5 7V20a.5.5 0 0 1-.5.5h-5v-6h-6v6H4a.5.5 0 0 1-.5-.5z" />,
  sources: (
    <>
      <path d="M7 3.5h7l4 4V20a.5.5 0 0 1-.5.5h-10A.5.5 0 0 1 7 20z" />
      <path d="M14 3.5V8h4" />
      <path d="M10 12h5M10 15.5h5" />
      <path d="M4.5 7v13.5a1 1 0 0 0 1 1H14" />
    </>
  ),
  review: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="m8 12.2 2.7 2.7L16 9.5" />
    </>
  ),
  decisions: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="m8.5 12.2 2.4 2.4 4.8-5" />
    </>
  ),
  picture: (
    <>
      <path d="m12 3.5 8.5 4.75L12 13 3.5 8.25z" />
      <path d="m3.5 12.5 8.5 4.75 8.5-4.75" />
      <path d="m3.5 16.5 8.5 4.75 8.5-4.75" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-4-4" />
    </>
  ),
  more: (
    <>
      <circle cx="5.5" cy="12" r="1.2" />
      <circle cx="12" cy="12" r="1.2" />
      <circle cx="18.5" cy="12" r="1.2" />
    </>
  ),
  import: (
    <>
      <path d="M12 3.5v11" />
      <path d="m7.5 10 4.5 4.5 4.5-4.5" />
      <path d="M4.5 15.5v3a1.5 1.5 0 0 0 1.5 1.5h12a1.5 1.5 0 0 0 1.5-1.5v-3" />
    </>
  ),
  records: (
    <>
      <path d="M9 6.5h11M9 12h11M9 17.5h11" />
      <circle cx="5" cy="6.5" r="1" />
      <circle cx="5" cy="12" r="1" />
      <circle cx="5" cy="17.5" r="1" />
    </>
  ),
  export: (
    <>
      <path d="M12 15V4" />
      <path d="M7.5 8.5 12 4l4.5 4.5" />
      <path d="M4.5 14.5v4a1.5 1.5 0 0 0 1.5 1.5h12a1.5 1.5 0 0 0 1.5-1.5v-4" />
    </>
  ),
  backup: (
    <>
      <ellipse cx="12" cy="6" rx="7" ry="2.5" />
      <path d="M5 6v12c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5V6" />
      <path d="M5 12c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5" />
    </>
  ),
  tokens: (
    <>
      <circle cx="8" cy="15.5" r="4" />
      <path d="m11 12.5 8.5-8.5M16 7l2.5 2.5M14 9l2 2" />
    </>
  ),
  spending: (
    <>
      <path d="M4.5 16a7.5 7.5 0 1 1 15 0" />
      <path d="M12 16l3.5-4" />
      <path d="M4.5 19.5h15" />
    </>
  ),
  glossary: (
    <>
      <path d="M5 4.5A1.5 1.5 0 0 1 6.5 3H19v15H6.5A1.5 1.5 0 0 0 5 19.5z" />
      <path d="M5 19.5A1.5 1.5 0 0 0 6.5 21H19v-3" />
      <path d="M9 7.5h6" />
    </>
  ),
  share: (
    <>
      <path d="M10.5 13.5a3.75 3.75 0 0 0 5.3 0l3-3a3.75 3.75 0 0 0-5.3-5.3l-1.2 1.2" />
      <path d="M13.5 10.5a3.75 3.75 0 0 0-5.3 0l-3 3a3.75 3.75 0 0 0 5.3 5.3l1.2-1.2" />
    </>
  ),
  people: (
    <>
      <circle cx="9" cy="8.5" r="3.25" />
      <path d="M3.5 19.5c.6-3.1 2.8-5 5.5-5s4.9 1.9 5.5 5" />
      <circle cx="16.5" cy="9.5" r="2.5" />
      <path d="M16 14.6c2.3-.1 4 1.5 4.5 4.4" />
    </>
  ),
  // A plug: an assistant connected to POII (Assistants, ADR-0015 §13).
  connector: (
    <>
      <path d="M9 3.5v4M15 3.5v4" />
      <path d="M6.5 7.5h11v3a5.5 5.5 0 0 1-11 0z" />
      <path d="M12 16v4.5" />
    </>
  ),
  // Two sliders: Settings (owner decision 18), the page that gathers what is set for this POII.
  settings: (
    <>
      <path d="M4.5 7.5h8.5M18 7.5h1.5M4.5 16.5h1.5M11 16.5h8.5" />
      <circle cx="15.5" cy="7.5" r="2.25" />
      <circle cx="8.5" cy="16.5" r="2.25" />
    </>
  ),
  account: (
    <>
      <circle cx="12" cy="8.5" r="4" />
      <path d="M4.5 20c.8-3.6 3.8-6 7.5-6s6.7 2.4 7.5 6" />
    </>
  ),
  signout: (
    <>
      <path d="M14 4.5H6.5A1.5 1.5 0 0 0 5 6v12a1.5 1.5 0 0 0 1.5 1.5H14" />
      <path d="M10.5 12H20M16.5 8.5 20 12l-3.5 3.5" />
    </>
  ),
  collapse: (
    <>
      <path d="m11 7-5 5 5 5" />
      <path d="m18 7-5 5 5 5" />
    </>
  ),
  expand: (
    <>
      <path d="m6 7 5 5-5 5" />
      <path d="m13 7 5 5-5 5" />
    </>
  ),
  close: <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />,
  /** A chevron: closed (pointing on) and open (pointing down), for a tree and a menu that opens. */
  right: <path d="m9.5 6 6 6-6 6" />,
  down: <path d="m6 9.5 6 6 6-6" />,
  plus: <path d="M12 5v14M5 12h14" />,
  spark: <path d="M11 3l1.9 5.1L18 10l-5.1 1.9L11 17l-1.9-5.1L4 10l5.1-1.9zM19 15v5M16.5 17.5h5" />,
  panel: <path d="M4 5h16v14H4zM14 5v14" />,
  menu: <path d="M4.5 7h15M4.5 12h15M4.5 17h15" />,
  labels: (
    <>
      <path d="M3.5 12.6V5a1.5 1.5 0 0 1 1.5-1.5h7.6a1.5 1.5 0 0 1 1.06.44l6.9 6.9a1.5 1.5 0 0 1 0 2.12l-7.6 7.6a1.5 1.5 0 0 1-2.12 0l-6.9-6.9a1.5 1.5 0 0 1-.44-1.06z" />
      <circle cx="8.5" cy="8.5" r="1.5" />
    </>
  ),
  rules: (
    <>
      <circle cx="6" cy="6" r="2.25" />
      <path d="M6 8.25V18h4.5" />
      <path d="M6 12h4.5" />
      <rect x="10.5" y="9.75" width="9.5" height="4.5" rx="1.25" />
      <rect x="10.5" y="15.75" width="9.5" height="4.5" rx="1.25" />
    </>
  ),
  files: <path d="M3.5 7A1.5 1.5 0 0 1 5 5.5h4.5l2 2H19A1.5 1.5 0 0 1 20.5 9v9a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 18z" />,
  view: <path d="M4.5 5.5h15l-6 7.5v5l-3 1.5v-6.5z" />,
  chat: <path d="M4.5 6A1.5 1.5 0 0 1 6 4.5h12A1.5 1.5 0 0 1 19.5 6v8a1.5 1.5 0 0 1-1.5 1.5h-7l-4.5 4v-4H6A1.5 1.5 0 0 1 4.5 14z" />,
  /** The message box's Send: an arrow up, on the round button. */
  send: (
    <>
      <path d="M12 19V5.5" />
      <path d="m6.5 11 5.5-5.5 5.5 5.5" />
    </>
  ),
  /** "Carry on where I stopped", under the message box. */
  clock: (
    <>
      <circle cx="12" cy="12" r="7.5" />
      <path d="M12 8v4.5l3 1.75" />
    </>
  ),
  /** A list that opens under a control ("Look in", the model). */
  chevron: <path d="m7.5 10 4.5 4.5 4.5-4.5" />,
  /** An AI model, beside its name in the message box. */
  sparkle: (
    <>
      <path d="M12 4.5 13.6 9 18 10.5 13.6 12 12 16.5 10.4 12 6 10.5 10.4 9z" />
      <path d="m18 15.5.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z" />
    </>
  ),
  // Braces: a hook, a program that runs beside a tool on the person's computer (the Claude Code hook, a project's
  // Connections).
  hook: (
    <>
      <path d="M9 4C7 4 6 5 6 7v2c0 1.5-1 3-2.5 3C5 12 6 13.5 6 15v2c0 2 1 3 3 3" />
      <path d="M15 4c2 0 3 1 3 3v2c0 1.5 1 3 2.5 3-1.5 0-2.5 1.5-2.5 3v2c0 2-1 3-3 3" />
    </>
  ),
  document: (
    <>
      <path d="M7 3.5h7l4 4V20a.5.5 0 0 1-.5.5h-11A.5.5 0 0 1 6 20V4a.5.5 0 0 1 .5-.5z" />
      <path d="M14 3.5V8h4M9.5 12h5M9.5 15.5h5" />
    </>
  ),
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof PATHS;

export function Icon({ name }: { name: IconName }) {
  return (
    <svg
      className="icon"
      viewBox="0 0 24 24"
      width="24"
      height="24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[name]}
    </svg>
  );
}

/** POII's mark, as in public/icon.svg: the New look's tile with a ring and two bars, drawn in the accent colour from the stylesheet. */
export function BrandMark() {
  return (
    <svg className="brand-mark" viewBox="0 0 64 64" width="30" height="30" aria-hidden="true" focusable="false">
      <rect className="brand-mark-tile" width="64" height="64" rx="19.2" />
      <circle className="brand-mark-line" cx="22.4" cy="32" r="9.07" fill="none" strokeWidth="4.69" />
      <rect className="brand-mark-dot" x="37.97" y="20.48" width="4.91" height="23.04" rx="2.45" />
      <rect className="brand-mark-dot" x="47.57" y="20.48" width="4.91" height="23.04" rx="2.45" />
    </svg>
  );
}
