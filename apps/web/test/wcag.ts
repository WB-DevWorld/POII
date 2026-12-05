// WCAG 2.2 AA checks that axe cannot decide (docs/accessibility-audit.md lists every criterion and how it is checked).
// Each one measures the page in the browser in a single page.evaluate, so it can run on every page of SCREEN_PAGES at
// every size of SCREEN_SIZES without loading the pages again: screens.spec.ts calls focusFaults and targetFaults after
// its layout check, and wcag22.spec.ts calls the rest. They return what they found, as lines a person can read; the
// specs assert that the lists are empty.
import type { Page } from '@playwright/test';

/** What can take focus or a pointer: the same list for focus (2.4.7, 2.4.11) and for target size (2.5.8). */
const CONTROLS =
  'a[href], area[href], button, input:not([type="hidden"]), select, textarea, summary, iframe, [tabindex], [contenteditable=""], [contenteditable="true"]';

/**
 * 2.4.7 focus visible, 2.4.11 focus not obscured (minimum) and 1.4.11 for the focus ring: every control on the page
 * that Tab can reach, focused the way Tab focuses it (the browser scrolls it into view the same way, honouring the
 * page's scroll-padding), shows a ring (an outline of at least 2 px, or a box-shadow), the ring's colour has 3:1
 * against what is behind it, and the control is not entirely hidden: at least one of five points over its visible
 * part shows the control itself, not a sheet, a bar or a header over it. A key is pressed first, so the browser
 * draws focus as it does for a keyboard (:focus-visible). Focus and scroll are put back afterwards.
 */
export async function focusFaults(page: Page): Promise<{ faults: string[]; controls: number }> {
  await page.keyboard.press('Shift');
  return page.evaluate(selector => {
    const faults: string[] = [];
    const scroll = { x: window.scrollX, y: window.scrollY };
    const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
    const rgba = (color: string) => {
      canvas.clearRect(0, 0, 1, 1);
      canvas.fillStyle = '#000';
      canvas.fillStyle = color;
      canvas.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data;
      return { r: r!, g: g!, b: b!, a: a! / 255 };
    };
    const luminance = ({ r, g, b }: { r: number; g: number; b: number }) => {
      const c = [r, g, b].map(v => {
        const s = v / 255;
        return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
    };
    const contrast = (a: { r: number; g: number; b: number }, b: { r: number; g: number; b: number }) => {
      const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
      return (hi! + 0.05) / (lo! + 0.05);
    };
    /** The colour behind an element's outline: the first ancestor with a background colour that is not see-through. */
    const behind = (el: Element) => {
      for (let at: Element | null = el.parentElement; at; at = at.parentElement) {
        const c = rgba(getComputedStyle(at).backgroundColor);
        if (c.a > 0.5) return c;
      }
      return rgba(getComputedStyle(document.documentElement).backgroundColor || '#fff');
    };
    const name = (el: Element) => {
      const text = (el.getAttribute('aria-label') ?? (el as HTMLElement).innerText ?? el.textContent ?? '').replace(/\s+/g, ' ').trim();
      const id = el.id ? `#${el.id}` : '';
      const testid = el.getAttribute('data-testid') ? `[${el.getAttribute('data-testid')}]` : '';
      return `${el.tagName.toLowerCase()}${id}${testid} "${text.slice(0, 50) || (el as HTMLInputElement).name || ''}"`;
    };
    const controls = Array.from(document.querySelectorAll<HTMLElement>(selector)).filter(
      el =>
        el.tabIndex >= 0 &&
        !(el as HTMLButtonElement).disabled &&
        !el.closest('[inert]') &&
        el.checkVisibility({ visibilityProperty: true }),
    );
    for (const el of controls) {
      el.focus();
      if (document.activeElement !== el) continue; // not focusable after all (Tab skips it too)
      const style = getComputedStyle(el);
      const outline = style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) >= 2;
      const shadow = style.boxShadow !== 'none';
      if (!outline && !shadow) faults.push(`${name(el)}: no focus ring (outline ${style.outlineStyle} ${style.outlineWidth})`);
      if (outline) {
        const ratio = contrast(rgba(style.outlineColor), behind(el));
        if (ratio < 3) faults.push(`${name(el)}: the focus ring has ${ratio.toFixed(2)}:1 against what is behind it`);
      }
      // Each line box on its own: a link that wraps has one per line, and their union is mostly other words.
      const boxes = Array.from(el.getClientRects())
        .map(r => ({ left: Math.max(r.left, 0), right: Math.min(r.right, window.innerWidth), top: Math.max(r.top, 0), bottom: Math.min(r.bottom, window.innerHeight) }))
        .filter(b => b.right > b.left && b.bottom > b.top);
      if (!boxes.length) {
        const r = el.getBoundingClientRect();
        faults.push(`${name(el)}: focused outside the window (${Math.round(r.left)},${Math.round(r.top)})`);
        continue;
      }
      const points = [[0.5, 0.5], [0.1, 0.1], [0.9, 0.1], [0.1, 0.9], [0.9, 0.9]] as const;
      const hits = boxes.flatMap(b => points.map(([x, y]) => document.elementFromPoint(b.left + (b.right - b.left) * x, b.top + (b.bottom - b.top) * y)));
      if (!hits.some(hit => hit && (hit === el || el.contains(hit)))) {
        const over = hits[0];
        const cover = over ? `${over.tagName.toLowerCase()}.${String((over as HTMLElement).className).slice(0, 40)}` : 'nothing';
        faults.push(`${name(el)}: focused but hidden behind ${cover}`);
      }
    }
    (document.activeElement as HTMLElement | null)?.blur();
    window.scrollTo(scroll.x, scroll.y);
    return { faults, controls: controls.length };
  }, CONTROLS);
}

/**
 * 2.5.8 target size (minimum), at every size, where axe looks at two: every control a pointer can use is at least
 * 24×24 px, or a 24 px circle centred on it touches no other control and no other small control's circle. A checkbox
 * or radio counts with its label (pressing the label works it). Left out, as the criterion leaves them out: a link in
 * a line of text (its height is the line's), and a control the page does not draw (visually hidden, or outside the
 * page until focused, like the skip link).
 */
export async function targetFaults(page: Page): Promise<{ faults: string[]; targets: number }> {
  return page.evaluate(selector => {
    type Target = { el: Element; name: string; left: number; top: number; right: number; bottom: number; small: boolean; fixed: boolean };
    const faults: string[] = [];
    const name = (el: Element) =>
      `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''} "${(el.getAttribute('aria-label') ?? el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 40)}"`;
    const inSentence = (el: Element) => {
      if (!getComputedStyle(el).display.startsWith('inline')) return false;
      let block: Element | null = el.parentElement;
      while (block && getComputedStyle(block).display.startsWith('inline')) block = block.parentElement;
      if (!block) return false;
      const own = (el.textContent ?? '').replace(/\s+/g, '');
      return (block.textContent ?? '').replace(/\s+/g, '').length > own.length;
    };
    /** In a sheet or bar fixed to the window: the page scrolls under it, so it is never measured against the page. */
    const fixedIn = (el: Element) => {
      for (let at: Element | null = el; at; at = at.parentElement) if (getComputedStyle(at).position === 'fixed') return true;
      return false;
    };
    const targets: Target[] = [];
    for (const el of Array.from(document.querySelectorAll<HTMLElement>(selector))) {
      if ((el as HTMLButtonElement).disabled || el.closest('[inert]') || !el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
      if (el.tabIndex < 0 && !el.matches('input, select, textarea, button, a[href]')) continue;
      let r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue; // visually hidden
      if (r.bottom + window.scrollY < 0 || r.right + window.scrollX < 0) continue; // outside the page until focused
      if (inSentence(el)) continue;
      const box = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
      if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
        for (const label of Array.from(el.labels ?? [])) {
          r = label.getBoundingClientRect();
          if (r.width > 0 && r.height > 0 && Math.abs(r.top - box.top) < 48) {
            box.left = Math.min(box.left, r.left);
            box.top = Math.min(box.top, r.top);
            box.right = Math.max(box.right, r.right);
            box.bottom = Math.max(box.bottom, r.bottom);
          }
        }
      }
      const small = box.right - box.left < 23.5 || box.bottom - box.top < 23.5;
      targets.push({ el, name: name(el), ...box, small, fixed: fixedIn(el) });
    }
    const centre = (t: Target) => ({ x: (t.left + t.right) / 2, y: (t.top + t.bottom) / 2 });
    const distanceToBox = (p: { x: number; y: number }, t: Target) =>
      Math.hypot(Math.max(t.left - p.x, 0, p.x - t.right), Math.max(t.top - p.y, 0, p.y - t.bottom));
    for (const t of targets.filter(t => t.small)) {
      const c = centre(t);
      for (const other of targets) {
        if (other === t || other.fixed !== t.fixed || other.el.contains(t.el) || t.el.contains(other.el)) continue;
        const crowded = other.small ? Math.hypot(centre(other).x - c.x, centre(other).y - c.y) < 24 : distanceToBox(c, other) < 12;
        if (crowded) {
          faults.push(`${t.name} (${Math.round(t.right - t.left)}×${Math.round(t.bottom - t.top)} px) is too close to ${other.name}`);
          break;
        }
      }
    }
    return { faults, targets: targets.length };
  }, CONTROLS);
}

/**
 * 1.4.12 text spacing: with the spacing the criterion names (line height 1.5, paragraphs 2 em apart, letters 0.12 em,
 * words 0.16 em) put on every element, no text is cut that was not cut before, and the page does not scroll sideways.
 * "Cut": an element that hides what overflows it (overflow hidden or clip, ellipsis included) and now holds more
 * than it shows. Applied through the style sheet API (the Content-Security-Policy allows it, a <style> element it
 * would not), and taken off afterwards.
 */
export async function spacingFaults(page: Page): Promise<{ faults: string[] }> {
  return page.evaluate(async () => {
    const hidden = (v: string) => v === 'hidden' || v === 'clip';
    const describe = (el: Element) =>
      `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}.${String((el as HTMLElement).className).split(' ')[0]?.slice(0, 30) ?? ''} "${(el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 40)}"`;
    const cut = () => {
      const found = new Map<Element, string>();
      for (const el of Array.from(document.querySelectorAll('body *'))) {
        const style = getComputedStyle(el);
        const x = hidden(style.overflowX);
        const y = hidden(style.overflowY);
        if (!x && !y) continue;
        if (!(el.textContent ?? '').trim()) continue;
        if (!el.checkVisibility({ visibilityProperty: true })) continue;
        const box = el.getBoundingClientRect();
        if (box.width < 2 || box.height < 2) continue; // visually hidden on purpose
        const wide = x && el.scrollWidth > el.clientWidth + 1;
        const tall = y && el.scrollHeight > el.clientHeight + 1;
        if (wide || tall) found.set(el, `${wide ? `${el.scrollWidth - el.clientWidth} px cut sideways` : ''}${wide && tall ? ', ' : ''}${tall ? `${el.scrollHeight - el.clientHeight} px cut below` : ''}`);
      }
      return found;
    };
    const before = cut();
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(
      '* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; } p { margin-bottom: 2em !important; }',
    );
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const faults: string[] = [];
    for (const [el, how] of cut()) if (!before.has(el)) faults.push(`${describe(el)}: ${how}`);
    const width = Math.min(window.innerWidth, document.documentElement.clientWidth);
    if (document.documentElement.scrollWidth > width + 1) faults.push(`the page scrolls sideways (${document.documentElement.scrollWidth} px in ${width} px)`);
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter(s => s !== sheet);
    return { faults };
  });
}

/**
 * 1.4.13 content on hover or focus: the style rules that show or hide something because another element is hovered
 * or focused (the hover or focus is on an element before the last one in the selector). Each must be reviewed
 * (dismissible, hoverable, persistent); wcag22.spec.ts holds the reviewed list. A rule that only changes the hovered
 * or focused element itself (a colour, a ring) is not listed.
 */
export async function hoverRevealRules(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const reveal = /(^|;)\s*(display|visibility|opacity|clip|clip-path|content|max-height|height|transform)\s*:/;
    const found = new Set<string>();
    const visit = (rules: CSSRuleList) => {
      for (const rule of Array.from(rules)) {
        if (rule instanceof CSSStyleRule) {
          if (!reveal.test(rule.style.cssText)) continue;
          for (const part of rule.selectorText.split(',')) {
            const compounds = part.trim().split(/\s*[\s>+~]\s*/);
            if (compounds.slice(0, -1).some(c => /:(hover|focus|focus-visible|focus-within)\b/.test(c))) found.add(part.trim());
          }
        }
        if ('cssRules' in rule && (rule as CSSGroupingRule).cssRules) visit((rule as CSSGroupingRule).cssRules);
      }
    };
    for (const sheet of Array.from(document.styleSheets)) {
      try {
        visit(sheet.cssRules);
      } catch {
        // A sheet from another origin cannot be read; POII serves none.
      }
    }
    return [...found].sort();
  });
}

/** For 2.4.2 and 3.2.3 / 3.2.6: the page's title, its main heading and the addresses in the menu, in order. */
export async function pageFacts(page: Page): Promise<{ title: string; heading: string; menu: string[] }> {
  return page.evaluate(() => ({
    title: document.title,
    heading: (document.querySelector('main h1')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
    menu: Array.from(document.querySelectorAll('nav[aria-label="Primary"] a[href]')).map(a => a.getAttribute('href') ?? ''),
  }));
}

/**
 * 2.4.4 link purpose, 2.5.3 label in name, 1.4.11 for fields, and 1.3.1 and 4.1.2 for names: no link or button is
 * named only "here", "more", "click here", "read more", "link", "this" or "details"; the words a control shows are
 * in its name; every text field, list or text box has an edge (its border, or its own background) with 3:1 against
 * what is around it, in the colour scheme the page is shown in (checkboxes and radio buttons are drawn by the
 * browser and are left out); an id that a label or an ARIA attribute points to is on one element only; and no
 * element without a role that may carry a name has one (a name on a plain <div>, <span>, <p> or <pre> is not read).
 */
export async function nameAndFieldFaults(page: Page): Promise<{ faults: string[] }> {
  return page.evaluate(() => {
    const faults: string[] = [];
    const generic = /^(here|click here|more|read more|link|this|go|details)$/i;
    const words = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    /** What a sighted person reads on the control: drawn text, aria-hidden or not; text hidden off-screen is not drawn. */
    const drawn = (el: Element) => {
      const parts: string[] = [];
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const parent = node.parentElement!;
        const box = parent.getBoundingClientRect();
        if (box.width > 1 && box.height > 1 && parent.checkVisibility({ visibilityProperty: true })) parts.push(node.textContent ?? '');
      }
      return words(parts.join(' '));
    };
    /** Its accessible name, near enough: aria-label, aria-labelledby, or its text without what is aria-hidden. */
    const named = (el: Element) => {
      const label = el.getAttribute('aria-label');
      if (label) return words(label);
      const by = el.getAttribute('aria-labelledby');
      if (by) return words(by.split(/\s+/).map(id => document.getElementById(id)?.textContent ?? '').join(' '));
      const parts: string[] = [];
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) if (!node.parentElement!.closest('[aria-hidden="true"]')) parts.push(node.textContent ?? '');
      return words(parts.join(' '));
    };
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('a[href], button, summary, [role="button"], [role="link"]'))) {
      if (!el.checkVisibility({ visibilityProperty: true })) continue;
      const name = (el.getAttribute('aria-label') ?? el.innerText ?? '').replace(/\s+/g, ' ').trim();
      if (generic.test(name)) faults.push(`${el.tagName.toLowerCase()} "${name}" does not say where it leads or what it does`);
      // 2.5.3 label in name, for every control (axe's rule looks only at those with aria-label): the words it shows
      // are in its name, in the same order, so a person can say what they see to a speech-control program.
      const shown = drawn(el);
      const spoken = named(el);
      if (shown && !spoken.includes(shown)) faults.push(`${el.tagName.toLowerCase()} shows "${shown}" but is named "${spoken}"`);
    }
    const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
    const rgba = (color: string) => {
      canvas.clearRect(0, 0, 1, 1);
      canvas.fillStyle = '#000';
      canvas.fillStyle = color;
      canvas.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data;
      return { r: r!, g: g!, b: b!, a: a! / 255 };
    };
    const luminance = ({ r, g, b }: { r: number; g: number; b: number }) => {
      const c = [r, g, b].map(v => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
      return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
    };
    const contrast = (a: { r: number; g: number; b: number }, b: { r: number; g: number; b: number }) => {
      const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
      return (hi! + 0.05) / (lo! + 0.05);
    };
    const around = (el: Element) => {
      for (let at: Element | null = el.parentElement; at; at = at.parentElement) {
        const c = rgba(getComputedStyle(at).backgroundColor);
        if (c.a > 0.5) return c;
      }
      return rgba(getComputedStyle(document.documentElement).backgroundColor || '#fff');
    };
    const fields = document.querySelectorAll<HTMLElement>('input:not([type="checkbox"], [type="radio"], [type="hidden"], [type="file"], [type="submit"], [type="button"]), select, textarea');
    for (const el of Array.from(fields)) {
      if (!el.checkVisibility({ visibilityProperty: true }) || el.getBoundingClientRect().width < 2) continue;
      const style = getComputedStyle(el);
      const outside = around(el);
      const border = parseFloat(style.borderTopWidth) > 0 && style.borderTopStyle !== 'none' ? contrast(rgba(style.borderTopColor), outside) : 0;
      const fill = rgba(style.backgroundColor);
      const own = fill.a > 0.5 ? contrast(fill, outside) : 0;
      if (Math.max(border, own) < 3) {
        faults.push(`${el.tagName.toLowerCase()}#${el.id || (el as HTMLInputElement).name}: its edge has ${Math.max(border, own).toFixed(2)}:1 against what is around it`);
      }
    }
    const pointedAt = new Set<string>();
    for (const el of Array.from(document.querySelectorAll('label[for]'))) pointedAt.add(el.getAttribute('for')!);
    for (const el of Array.from(document.querySelectorAll('[aria-labelledby], [aria-describedby], [aria-controls]'))) {
      for (const attr of ['aria-labelledby', 'aria-describedby', 'aria-controls']) (el.getAttribute(attr) ?? '').split(/\s+/).filter(Boolean).forEach(id => pointedAt.add(id));
    }
    for (const id of pointedAt) {
      const many = document.querySelectorAll(`[id="${CSS.escape(id)}"]`).length;
      if (many > 1) faults.push(`#${id} is on ${many} elements, and a label or an ARIA attribute points to it`);
    }
    for (const el of Array.from(document.querySelectorAll('div[aria-label], span[aria-label], p[aria-label], pre[aria-label], div[aria-labelledby], span[aria-labelledby], p[aria-labelledby], pre[aria-labelledby]'))) {
      if (!el.getAttribute('role')) faults.push(`${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''} has a name but no role that carries one`);
    }
    return { faults };
  });
}

/**
 * 2.1.1 keyboard, 2.1.2 no keyboard trap and 3.2.1 on focus, with real presses of Tab: Tab goes round the whole page
 * and comes back to where it started (past the end it leaves the page and comes back at the top; a page opened at a
 * #fragment starts there), reaching every control the page shows on the way, and never comes back to one before the
 * round is done (a trap). A field the browser divides into parts (a date: day, month, year) takes several presses;
 * a group of radio buttons takes one (the arrow keys move inside it). Focusing never changes the address. Returns
 * what went wrong, with the controls Tab never reached.
 */
export async function tabWalkFaults(page: Page): Promise<{ faults: string[]; stops: number }> {
  const url = page.url();
  const expected = await page.evaluate(selector => {
    const shown = Array.from(document.querySelectorAll<HTMLElement>(selector)).filter(
      el => el.tabIndex >= 0 && !(el as HTMLButtonElement).disabled && !el.closest('[inert]') && el.checkVisibility({ visibilityProperty: true }),
    );
    shown.forEach((el, i) => el.setAttribute('data-tab-walk', String(i)));
    return shown.length;
  }, CONTROLS);
  const faults: string[] = [];
  const seen = new Set<string>();
  let first: string | null = null;
  let previous: string | null = null;
  let round = false;
  const presses = expected * 3 + 30;
  for (let press = 0; press < presses; press++) {
    await page.keyboard.press('Tab');
    const at = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body || el === document.documentElement) return null;
      // Something Tab reaches that is not in the list (a scrolling box the browser makes focusable): named on arrival.
      if (!el.hasAttribute('data-tab-walk')) el.setAttribute('data-tab-walk', `extra-${document.querySelectorAll('[data-tab-walk^="extra-"]').length}`);
      return el.getAttribute('data-tab-walk')!;
    });
    if (page.url() !== url) {
      faults.push(`Tab ${press + 1} changed the address to ${page.url()}`);
      break;
    }
    if (at === null || at === previous) {
      previous = at;
      continue; // out of the page, before coming back at the top; or a part of the same field
    }
    previous = at;
    if (first === null) first = at;
    else if (at === first) {
      round = true;
      break;
    } else if (seen.has(at)) {
      faults.push(`Tab came back to control ${at} before going round the page: a trap`);
      break;
    }
    seen.add(at);
  }
  if (!round && !faults.length) faults.push(`Tab did not go round the page in ${presses} presses: a trap`);
  const missed = await page.evaluate(
    reached => {
      const lines: string[] = [];
      const done = (el: HTMLElement) => reached.includes(el.getAttribute('data-tab-walk')!);
      for (const el of Array.from(document.querySelectorAll<HTMLElement>('[data-tab-walk]'))) {
        const radio = el instanceof HTMLInputElement && el.type === 'radio' && el.name;
        const group = radio ? Array.from(document.querySelectorAll<HTMLElement>(`input[type="radio"][name="${CSS.escape(el.name)}"]`)) : [el];
        if (!group.some(done) && el.checkVisibility({ visibilityProperty: true })) {
          lines.push(`${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''} "${(el.getAttribute('aria-label') || el.textContent || (el as HTMLInputElement).name || '').replace(/\s+/g, ' ').trim().slice(0, 40)}"`);
        }
      }
      for (const el of Array.from(document.querySelectorAll('[data-tab-walk]'))) el.removeAttribute('data-tab-walk');
      return lines;
    },
    [...seen],
  );
  if (round) for (const line of missed) faults.push(`Tab never reached ${line}`);
  return { faults, stops: seen.size };
}
