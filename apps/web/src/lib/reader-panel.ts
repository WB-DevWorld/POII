// The Reader's panel (ADR-0023 §2 and §5; the New look's Reader, choice 1): one panel with three parts, "This passage",
// "Marks" and "Details". Each part is a link (`?panel=passage|marks|details#reader-panel`), as the chat's evidence views
// are, so the panel works without JavaScript. Pure, no React.

export const PANEL_PARTS = ['passage', 'marks', 'details'] as const;
export type PanelPart = (typeof PANEL_PARTS)[number];

/** `?panel=`: the part asked for, or null for none (the Reader then chooses by what is open). */
export function panelParam(value: string | undefined): PanelPart | null {
  return (PANEL_PARTS as readonly string[]).includes(value ?? '') ? (value as PanelPart) : null;
}

/**
 * The part the panel shows, and whether it is open as a sheet on a phone or a tablet (beside the text on a desktop it
 * is always there). What the address names comes first; then what the person is doing (a picked passage, an open mark,
 * a passage to add to a record), then the old `?details=1`, then a passage a link points to; else the marks.
 */
export function panelState(q: {
  panel: PanelPart | null;
  picking: boolean;
  markOpen: boolean;
  adding: boolean;
  details: boolean;
  passageAsked: boolean;
}): { part: PanelPart; open: boolean } {
  const part: PanelPart =
    q.panel ?? (q.picking || q.markOpen || q.adding ? 'passage' : q.details ? 'details' : q.passageAsked ? 'passage' : 'marks');
  const open = !!q.panel || q.picking || q.markOpen || q.adding || q.details;
  return { part, open };
}

/**
 * The letters on a speaker's avatar: the first letter of the first two words of the name, as capitals ("Kim Lee" is
 * "KL", "You" is "Y"). A name without a letter or digit gets "?".
 */
export function initials(name: string): string {
  const words = name
    .split(/\s+/)
    .map(w => w.replace(/[^\p{L}\p{N}]/gu, ''))
    .filter(Boolean);
  if (!words.length) return '?';
  return words
    .slice(0, 2)
    .map(w => [...w][0]!.toLocaleUpperCase('en'))
    .join('');
}

/** A size in words for the page head: "512 bytes", "18 KB", "1.2 MB" (1 KB is 1,000 bytes, as most people count). */
export function sizeWords(bytes: number): string {
  if (bytes < 1000) return `${bytes} ${bytes === 1 ? 'byte' : 'bytes'}`;
  if (bytes < 1_000_000) return `${Math.round(bytes / 1000)} KB`;
  const mb = bytes / 1_000_000;
  return `${mb < 10 ? mb.toFixed(1).replace(/\.0$/, '') : Math.round(mb)} MB`;
}
