'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import styles from './ReaderKeys.module.css';

// The reading view's keys, from the sketch "Large screen: five panes": J and K move between marks, [ and ] between the
// sources filed in the same folder, and ? lists the keys. Every key only follows a link the page already shows (the
// mark card's "Next mark", the folder pane), so nothing here works differently from the links, and the page works
// the same without JavaScript. Keys are left alone while typing in a field, and with Ctrl, Alt or Cmd held (AltGr,
// which some keyboards need for [ and ], still counts).
//
// The single keys (J, K, [, ] and ?) can be turned off (WCAG 2.1.4, character key shortcuts): someone who talks to the
// computer, or types with one finger, can set one off by accident. The switch is in the list of keys and beside the
// hint, kept in this browser (localStorage, or until the page is left when the browser keeps no site data); Escape and
// the arrow keys in the text are not single characters and stay.

export type ReaderKeyLinks = {
  /** J: the next mark, or the first one when none is open. */
  next?: string;
  /** K: the previous mark, or the last one when none is open. */
  previous?: string;
  /** Escape: close the open mark. */
  close?: string;
  /** ]: the next source in the same folder. */
  nextSource?: string;
  /** [: the previous source in the same folder. */
  previousSource?: string;
};

const KEYS_SETTING = 'poii-reader-keys';
const changed = new Set<() => void>();
/**
 * The switch's setting when storage refused it (site data blocked, some private windows), held here so the switch
 * still works: it lasts until the page is left. Undefined while storage keeps the setting.
 */
let heldHere: boolean | undefined;

function singleKeysOn(): boolean {
  if (heldHere !== undefined) return heldHere;
  try {
    return window.localStorage.getItem(KEYS_SETTING) !== 'off';
  } catch {
    return true;
  }
}

function setSingleKeys(on: boolean) {
  try {
    if (on) window.localStorage.removeItem(KEYS_SETTING);
    else window.localStorage.setItem(KEYS_SETTING, 'off');
    heldHere = undefined;
  } catch {
    heldHere = on;
  }
  for (const listener of changed) listener();
}

function watchSingleKeys(listener: () => void) {
  changed.add(listener);
  window.addEventListener('storage', listener);
  return () => {
    changed.delete(listener);
    window.removeEventListener('storage', listener);
  };
}

/** Whether the single keys work; on the server and before the page's script runs, as by default: on. */
function useSingleKeys(): boolean {
  return useSyncExternalStore(watchSingleKeys, singleKeysOn, () => true);
}

function typing(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || !!target.closest('input, textarea, select, [contenteditable="true"]');
}

/**
 * Something lies over the Reader that Escape closes first: the menu's drawer (a native popover) or any other popover or
 * dialog. The browser closes it after this keydown, so the keys leave Escape, and every other key, to it: Escape closes
 * only the topmost thing, never the drawer and the open mark at once.
 */
function overlayOpen(): boolean {
  try {
    return !!document.querySelector(':popover-open, dialog[open]');
  } catch {
    // A browser that does not know :popover-open has no popovers open.
    return !!document.querySelector('dialog[open]');
  }
}

export function ReaderKeys({ links }: { links: ReaderKeyLinks }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const on = useSingleKeys();

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.metaKey) return;
      if (event.ctrlKey !== event.altKey) return; // Ctrl or Alt alone: a shortcut of the browser's; both: AltGr
      if (typing(event.target) || dialog.current?.open || overlayOpen()) return;
      if (event.key !== 'Escape' && !singleKeysOn()) return;
      const go = (href: string | undefined) => {
        if (!href) return;
        event.preventDefault();
        window.location.assign(href);
      };
      switch (event.key) {
        case 'j':
        case 'J':
          return go(links.next);
        case 'k':
        case 'K':
          return go(links.previous);
        case ']':
          return go(links.nextSource);
        case '[':
          return go(links.previousSource);
        case 'Escape':
          return go(links.close);
        case '?':
          event.preventDefault();
          dialog.current?.showModal();
          return;
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [links]);

  return (
    <dialog ref={dialog} id={KEYS_DIALOG_ID} className={styles.dialog} aria-labelledby="reader-keys-title" data-testid="reader-keys">
      <h2 id="reader-keys-title" className={styles.title}>Keys for reading</h2>
      <dl className={styles.shortcutList}>
        <dt><kbd>J</kbd> <kbd>K</kbd></dt>
        <dd>Next and previous mark</dd>
        <dt><kbd>[</kbd> <kbd>]</kbd></dt>
        <dd>Previous and next source in this folder</dd>
        <dt><kbd>Esc</kbd></dt>
        <dd>Close the open mark</dd>
        <dt><kbd>←</kbd> <kbd>→</kbd> <kbd>↑</kbd> <kbd>↓</kbd></dt>
        <dd>In the text: choose words to mark; with <kbd>Shift</kbd>, select more; then <kbd>Tab</kbd> to say what they are</dd>
        <dt><kbd>?</kbd></dt>
        <dd>Show these keys</dd>
      </dl>
      <p className={styles.setting}>
        <input id="reader-single-keys" type="checkbox" checked={on} onChange={e => setSingleKeys(e.currentTarget.checked)} data-testid="reader-single-keys" />
        <label htmlFor="reader-single-keys">Use the single keys J, K, [, ] and ?</label>
      </p>
      <form method="dialog">
        <button type="submit" className="secondary">Close</button>
      </form>
    </dialog>
  );
}

const KEYS_DIALOG_ID = 'reader-keys';

/**
 * "Keys: J and K move between marks, [ and ] between sources, ? shows all keys.", with a switch to turn the single keys
 * off (or on again). Drawn only once the keys work (after the page's script has run), on a device with a fine
 * pointer, where a keyboard is likely; on a phone only while the keys are off, so they can be turned on again.
 */
export function ReaderKeysHint({ className }: { className?: string }) {
  const [fine, setFine] = useState(false);
  const on = useSingleKeys();
  useEffect(() => {
    setFine(window.matchMedia('(hover: hover) and (pointer: fine)').matches);
  }, []);
  if (on && !fine) return null;
  // The switch stays the same element whichever words come before it, so it keeps focus when pressed.
  return (
    <p className={className} data-testid="reader-keys-hint" data-off={on ? undefined : ''}>
      {on ? (
        <span>
          Keys: <kbd>J</kbd> and <kbd>K</kbd> move between marks, <kbd>[</kbd> and <kbd>]</kbd> between sources in this folder,{' '}
          <kbd>?</kbd> shows all keys.
        </span>
      ) : (
        <span>The single keys (J, K, [, ] and ?) are off.</span>
      )}{' '}
      <button type="button" className={`secondary ${styles.toggle}`} onClick={() => setSingleKeys(!on)} data-testid="reader-keys-toggle">
        {on ? 'Turn the single keys off' : 'Turn them on'}
      </button>
    </p>
  );
}
