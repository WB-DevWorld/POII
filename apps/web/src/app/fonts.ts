// POII's own fonts (ADR-0023 §3 "Type"): headings in Instrument Serif 400, everything else in Geist 400 to 600, raw
// text and code in Geist Mono 400. POII serves the files itself; no request goes to a font host, so the
// Content-Security-Policy keeps `font-src 'self'` and nothing in it changes.
//
// How they reach the browser. `next/font/local` builds each file into the app's static files
// (/_next/static/media/<name>.<hash>.woff2), which are served without a session and cached for a year (the gated
// src/proxy.ts skips /_next/static, so the sign-in page gets them too), and writes one `@font-face` per file into the
// app's stylesheet, with `font-display: swap`: text shows at once in the fallback and changes when the file is there.
// A font under public/ would need a session and be sent `no-store`.
//
// Importing this module is enough (the root layout does): nothing uses the class names next/font returns. Each
// `declarations` entry names the family as globals.css calls it (`--font-sans`, `--font-display`, `--font-mono`), and
// globals.css holds the fallback faces, tuned per system font, so next/font's own Arial fallback is off.
//
// Preloaded (a `Link: rel=preload` header on every page, the offline page included): Geist, which every page's text
// uses in all three weights, and Instrument Serif, which every page's main heading uses. Not Geist Mono: only raw
// text and code use it, on few pages, and the browser fetches it when such text is on the page.
//
// The files (src/app/fonts/, 43,272 bytes together; woff2 is compressed already and is sent as it is):
// - geist-latin-wght-400-600.woff2, 19,792 bytes: one variable file for the weights 400 to 600. Three static files
//   (400, 500, 600) made the same way are 36,300 bytes. From Geist-Variable.woff2 of the npm package geist 1.9.2.
// - geist-mono-latin-400.woff2, 9,012 bytes. From GeistMono-Regular.woff2 of geist 1.9.2.
// - instrument-serif-latin-400.woff2, 14,468 bytes. From instrument-serif-latin-400-normal.woff2 of
//   @fontsource/instrument-serif 5.3.1.
// All three are under the SIL Open Font License 1.1 with no reserved font name; the licence texts are beside them
// (OFL-Geist.txt, OFL-Instrument-Serif.txt).
//
// How they were made, with fontTools 4.69.1 (`pip install fonttools brotli`), so a newer release can be cut the same way:
//   fonttools varLib.instancer Geist-Variable.woff2 wght=400:600 -o geist.ttf          (Geist only: keep 400 to 600)
//   fonttools subset <file> --unicodes=<LATIN> --layout-features+=tnum,pnum,case \
//     --name-IDs=0,1,2,3,4,5,6,13,14 --no-hinting --flavor=woff2 --output-file=<name>.woff2
// LATIN is Google Fonts' "latin" range with the arrows, the comparison signs and the shapes POII's screens use:
//   U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,
//   U+2190-2193,U+2212,U+2215,U+2264-2265,U+25A0,U+25B2,U+25B8,U+25BE,U+25C6,U+25CF,U+FEFF,U+FFFD
// A character outside it (another script in a person's own text) is drawn in the system font, as before. Hinting is
// left out: Geist's variable file has none, and it roughly halves the other two. No italic and no weight above 600 is
// shipped: the browser slants Geist for italic text, and draws weight 700 with the 600 outlines.
//
// scripts/page-weight.ts holds the font budget (FONT_BUDGET_BYTES, FONT_PRELOAD_BUDGET_BYTES); the build check and
// test/fonts.spec.ts fail when the files or the preloaded part grow past it.
import localFont from 'next/font/local';

export const geist = localFont({
  src: './fonts/geist-latin-wght-400-600.woff2',
  weight: '400 600',
  style: 'normal',
  display: 'swap',
  preload: true,
  adjustFontFallback: false,
  declarations: [{ prop: 'font-family', value: 'Geist' }],
});

export const instrumentSerif = localFont({
  src: './fonts/instrument-serif-latin-400.woff2',
  weight: '400',
  style: 'normal',
  display: 'swap',
  preload: true,
  adjustFontFallback: false,
  declarations: [{ prop: 'font-family', value: 'Instrument Serif' }],
});

export const geistMono = localFont({
  src: './fonts/geist-mono-latin-400.woff2',
  weight: '400',
  style: 'normal',
  display: 'swap',
  preload: false,
  adjustFontFallback: false,
  declarations: [{ prop: 'font-family', value: 'Geist Mono' }],
});
