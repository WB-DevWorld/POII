# Accessibility audit: WCAG 2.2, levels A and AA

Written 2026-12-05 on the branch `test/wcag22-checks` (stacked on #224, `test/keyboard-journey`). ADR-0015's target is WCAG 2.2 AA. This page has one row for each of the 55 success criteria at levels A and AA (4.1.1 Parsing was removed from WCAG 2.2 and is not counted): how it is checked, what was found, and what is left. `docs/release-one-status.md` sums it up in its Accessibility row.

## How the checks run

| Short name | What it is | When it runs |
| --- | --- | --- |
| **axe** | `apps/web/test/a11y.spec.ts`: axe-core 4.14 on every page in `SCREEN_PAGES` (`apps/web/test/screens.ts`, 46 pages), at 1280×800 in the light theme and at 390×844 in the dark theme, with the WCAG 2.2 target-size rule switched on; fails on any serious or critical finding. Also the phone's More sheet and the collapsed menu's sheet. | CI, browser smoke |
| **screens** | `apps/web/test/screens.spec.ts`: every page at 15 sizes (phones, tablets and desktops, portrait and landscape, 2560 px, and 200% zoom). Layout: no sideways scroll, the menu and the main heading in sight, menu controls of 44 px. Since this branch, on every page at every size, `focusFaults` and `targetFaults` from `apps/web/test/wcag.ts` (below). | CI, browser smoke |
| **wcag22** | `apps/web/test/wcag22.spec.ts`: on every page of `SCREEN_PAGES`, at 1280×800 light and 390×844 dark: a Tab round of the page, text spacing, hover and focus rules, names and fields, titles, headings and menus; and on their own the main forms' errors, signing in, and the reading view's single keys. | CI, browser smoke |
| **source** | `apps/web/test/wcag-source.test.ts`: reads the web app's code under `apps/web/src` for what the criterion forbids (dragging, motion, timers, paste blocking, key listeners, changes of context). Each allowance names its file; a new use elsewhere fails. | CI, unit tests |
| **keyboard** | `apps/web/test/keyboard-journey.spec.ts` (the whole journey by keyboard alone, at 1280×800 and 390×844; and, since this branch, the reading view with a mark open at 568×320 and 768×1024), `apps/web/test/keyboard.spec.ts`, and `apps/web/test/signin.spec.ts` (the sign-in run). At every stop: where focus is, that a ring shows, and that nothing hides it. | CI |
| **review** | Read in the code and on the pages on 2026-12-05 for this audit. Not repeated by CI: a change can undo it without a test failing. | Once |

What the checks in `apps/web/test/wcag.ts` measure, in the page, after it has loaded:

- `focusFaults` (2.4.7, 2.4.11, 1.4.11): each control Tab can reach is focused the way Tab focuses it (after a key press, so `:focus-visible` applies, and scrolled as Tab scrolls). It must show an outline of at least 2 px or a box-shadow, the ring's colour must have 3:1 against the background behind it, and at least one of five points over each of its boxes must show the control itself, not a header, a bar or a sheet.
- `targetFaults` (2.5.8): each control is at least 24×24 px, or a 24 px circle centred on it touches no other control or circle. A checkbox or radio counts together with its label. Left out, as the criterion leaves them out: links inside a sentence, and controls the page does not draw. Also left out: a pair where one control is in a fixed bar and the other scrolls under it, since scrolling moves them apart.
- `spacingFaults` (1.4.12): applies line height 1.5, paragraph spacing 2 em, letter spacing 0.12 em and word spacing 0.16 em to every element (through the style sheet API, which the Content-Security-Policy allows). It then lists any element that hides overflow and now cuts text it did not cut before, and any sideways scroll.
- `hoverRevealRules` (1.4.13): every style rule that shows, hides or moves something because a different element is hovered or focused.
- `nameAndFieldFaults` (2.4.4, 2.5.3, 1.4.11, 1.3.1, 4.1.2): no link or button named only "here", "more", "click here", "read more", "link", "this", "go" or "details". The words a control shows must be in its accessible name. Every text field, list and text box must have an edge (border or own background) with 3:1 against what is around it. An id that a label or an ARIA attribute points to must be on one element only, and no plain `div`, `span`, `p` or `pre` may carry a name without a role (the name would not be read).
- `tabWalkFaults` (2.1.1, 2.1.2, 3.2.1): presses Tab until focus comes back to where it started. Every control the page shows must be reached (a radio group counts once), none may be reached twice before the round ends (a trap), and focusing may never change the address.

## Result

Every one of the 55 criteria has a check or a recorded result. 45 have a check that runs in CI (some with a review beside it); 4 rest on the review alone (1.3.3, 1.4.5, 3.1.2, 3.3.4); 6 do not apply, because POII has no audio or video (1.2.1 to 1.2.5, 1.4.2), and the source test keeps it so. 48 pass and one is partial: 3.1.2, for the text people bring in. No screen-reader pass has been made (see "What is left").

Results: **Pass** means the check passes or the review found nothing; **N/A** means POII has nothing the criterion applies to, and the source test keeps it that way; **Partly** names what is not met.

## Perceivable

| Criterion | Level | How it is checked | Result | What is left |
| --- | --- | --- | --- | --- |
| 1.1.1 Non-text content | A | axe (`image-alt`, `svg-img-alt`, `role-img-alt`, `input-image-alt`, `area-alt`, `object-alt`). Review: the web app has no `<img>`; the menu's icons and the brand mark are `aria-hidden` beside their words; the shapes beside mark kinds are `aria-hidden` beside the kind in words. | Pass | Nothing. |
| 1.2.1 Audio-only and video-only (prerecorded) | A | source: no `<audio>`, `<video>`, `<iframe>`, `<embed>`, `<object>` or autoplay anywhere under `apps/web/src`. | N/A | Captions and transcripts the day POII shows audio or video. |
| 1.2.2 Captions (prerecorded) | A | As 1.2.1. | N/A | As 1.2.1. |
| 1.2.3 Audio description or media alternative (prerecorded) | A | As 1.2.1. | N/A | As 1.2.1. |
| 1.2.4 Captions (live) | AA | As 1.2.1. | N/A | As 1.2.1. |
| 1.2.5 Audio description (prerecorded) | AA | As 1.2.1. | N/A | As 1.2.1. |
| 1.3.1 Info and relationships | A | axe (lists, definition lists, tables, labels, ARIA parents and children, headings that are empty). wcag22: every id a label or ARIA attribute points to is unique. Review: radio groups are in a `fieldset` with a `legend` (export, picture, AI cap, invite, tokens, reading view, opening screen); hints are tied to their fields with `aria-describedby`; headings follow the page's sections; the reading text is one `article` named "Source text", each message a `section`. | Pass | A screen-reader pass would confirm what the review read. |
| 1.3.2 Meaningful sequence | A | Review: the shell has one order at every size (skip link, header, menu, main; `apps/web/src/app/layout.tsx`), and the only CSS that places things is the shell's grid, which follows that order; nothing uses `order` or a reversed flex direction. wcag22's Tab round passes every control in that order. | Pass | Nothing. |
| 1.3.3 Sensory characteristics | A | Review of the words the pages show: where an instruction says "above" or "below" it also names the thing ("Make one above" next to the "Make a backup" button, "Download it from the list below"), and the order on the screen is the order in the page. No instruction refers to a colour or a shape alone. | Pass | Nothing. |
| 1.3.4 Orientation | AA | screens: every page in portrait and landscape at phone, tablet and desktop sizes. Review: nothing locks the orientation; the web manifest sets none; the one orientation media query lays the reading view's card out beside the text on a phone held sideways. | Pass | Nothing. |
| 1.3.5 Identify input purpose | AA | source: every field that asks about the person (signing in, joining from an invitation) says what it asks: `username`, `name`, `current-password`, `new-password`. wcag22 checks the sign-in page's two fields in the browser. | Pass | Nothing. Other fields ask about the work, not the person, and say `autocomplete="off"`. |
| 1.4.1 Use of colour | A | axe (`link-in-text-block`). Review: mark kinds have a shape and a word as well as a colour; review states are tags with words; problems are words in an alert; the current menu item is `aria-current` and keeps an outline in forced colours (screens, "forced colours"). | Pass | Nothing. |
| 1.4.2 Audio control | A | source: no audio (as 1.2.1). | N/A | Nothing. |
| 1.4.3 Contrast (minimum) | AA | axe (`color-contrast`) on every page in the light and the dark theme. Review of what axe left as "needs review" (every page, at 1440×900 and 390×844): shapes and arrows with no letters (beside words, so not text), and text partly scrolled out of its box (the last menu item at 1440×900, table headers in a phone's scroll box), in the same colours as their neighbours, which pass. The CSS has no gradient or background picture. | Pass | Nothing. |
| 1.4.4 Resize text | AA | screens: every page at 200% zoom of 1280×720 and of 1920×1080: no sideways scroll, menu and heading in sight. Sizes are in `rem`, so the browser's text size setting applies. | Pass | Text-only zoom (Firefox's "Zoom text only") has not been tried. |
| 1.4.5 Images of text | AA | Review: no images of text; the icons are drawn shapes, the brand mark (a logo) is the only drawn word. | Pass | Nothing. |
| 1.4.10 Reflow | AA | screens: every page at 320×568 (1280 px at 400%) and the 200% sizes, with no sideways scroll; wcag22's text-spacing pass at 390 px. `test/layout-clip-overlap` (#225) adds clipping and overlap checks at every size. | Pass | Nothing. |
| 1.4.11 Non-text contrast | AA | screens (`focusFaults`): the focus ring has 3:1 against what is behind it, on every page at every size. wcag22 (`nameAndFieldFaults`): every text field, list and text box has an edge with 3:1, light and dark. | Pass | Checkboxes, radio buttons and progress bars are drawn by the browser and were left out; the highlight of a marked passage carries its kind in words beside it, so it is not needed to understand it. |
| 1.4.12 Text spacing | AA | wcag22 (`spacingFaults`) on every page, at 1280×800 and 390×844: nothing newly cut, no sideways scroll. | Pass (fixed in this branch: in the current picture's "What changed", a record title with a long unbroken run made a phone's page scroll sideways) | Nothing. |
| 1.4.13 Content on hover or focus | AA | wcag22 (`hoverRevealRules`): no style rule shows content because another element is hovered or focused (the skip link shows itself when it has focus). source: no `mouseenter`, `mouseover` or similar handler; `onFocus` only selects the text of a field (invite link, share link, new token, a new assistant's id and secret). | Pass | Tooltips from `title` attributes are drawn by the browser, which the criterion leaves out. They repeat a code (also in the Glossary) or a detail such as where a backup was written; nothing is only there. |

## Operable

| Criterion | Level | How it is checked | Result | What is left |
| --- | --- | --- | --- | --- |
| 2.1.1 Keyboard | A | keyboard: the whole journey (paste, read, choose a passage with the arrow keys, mark, confirm, picture, file, export) with keys only, on a desktop and a phone; sign-in by keyboard. wcag22: Tab reaches every control on every page. | Pass | Nothing. |
| 2.1.2 No keyboard trap | A | wcag22: on every page Tab goes round and comes back without being held anywhere. wcag22 and `sketch-rest.spec.ts`: the reading view's list of keys (a modal dialog) closes with Escape. | Pass | Nothing. |
| 2.1.4 Character key shortcuts | A | wcag22: the reading view's single keys (J, K, [, ], ?) can be turned off from the hint beside the text and from the list of keys, stay off in that browser (until the page is left when it keeps no site data), and do nothing while off. source: the only key listeners are the reading view's, the arrow keys of choosing a passage, Ask POII's Ctrl+Enter (Cmd+Enter) to send, which needs a modifier, and the page-timing observer. | Pass (fixed in this branch) | Nothing. The setting is kept in the browser, not in the person's settings (see "Owner choices"). |
| 2.2.1 Timing adjustable | A | source: every timer is named, and each one polls a job or retries, or waits a short while for an Ask POII answer before showing the chat; none ends a session or hides content. Review: a session lasts 336 hours by default (`POII_SESSION_TTL_HOURS`), beyond the criterion's 20 hours. | Pass | An operator can set the session shorter than 20 hours (the setting allows 0 to 2,160); then the sign-in ends without a warning. Owner choice below. |
| 2.2.2 Pause, stop, hide | A | source: nothing moves, blinks or scrolls by itself (no `marquee`, `blink`, endless animation, autoplay). screens: with reduced motion, animations and transitions end at once. Review: a running job's progress updates by itself, but only after the person started the job, and only until it ends. | Pass | Nothing. |
| 2.3.1 Three flashes or below threshold | A | source: no endless animation; review: nothing flashes. | Pass | Nothing. |
| 2.4.1 Bypass blocks | A | keyboard: the skip link leads to the main content. axe (`bypass`). | Pass | Nothing. |
| 2.4.2 Page titled | A | wcag22: every page has a title of its own, ending "· POII" (a shared link: "Shared from POII"). | Pass (fixed in this branch: Start at `/` was titled "POII") | Pages of one item are titled by what they are ("Read", "Source", "Record", "Label"), not by the item's name. See "Owner choices". |
| 2.4.3 Focus order | A | keyboard: focus at every stop of the journey, after every form is sent (the notice takes focus) and in sheets. wcag22: when a form fails and the button that sent it is gone, focus goes to the problem. | Pass (fixed in this branch: focus fell to the page) | Nothing. |
| 2.4.4 Link purpose (in context) | A | wcag22 (`nameAndFieldFaults`): no link or button is named only "here", "more", "click here" and so on. axe (`link-name`). | Pass | Nothing. |
| 2.4.5 Multiple ways | AA | wcag22: the same menu on every page. Review: every page can be reached from the menu, from Search (header and menu) and by browsing Files and folders. | Pass | Nothing. |
| 2.4.6 Headings and labels | AA | wcag22: every page has a main heading. axe (`empty-heading`, `label`). Review: headings and labels say what follows them. | Pass | Nothing. |
| 2.4.7 Focus visible | AA | screens (`focusFaults`): every control Tab reaches shows a ring, on every page at every size. keyboard: at every stop of the journey. | Pass | Nothing. |
| 2.4.11 Focus not obscured (minimum) | AA | screens (`focusFaults`): no focused control is hidden behind a header, a bar or a sheet, on every page at every size. keyboard: the reading view with a mark open at 568×320 and 768×1024, every stop by Tab and Shift+Tab. | Pass (fixed in this branch: on a tablet and on a phone held sideways, the mark's side sheet covered the links in the reading view's header) | The cards `SCREEN_PAGES` does not open (words chosen to mark, a label or a passage being added) are checked by the keyboard journey at 1280×800 and 390×844 only; they are the same sheet as an open mark. |
| 2.5.1 Pointer gestures | A | source: no path or multi-point gesture. | Pass | Nothing. |
| 2.5.2 Pointer cancellation | A | source: only the reading view's bar for marking listens to the press of a pointer, and only so the press does not clear the selected words; every action happens on release (a click). | Pass | Nothing. |
| 2.5.3 Label in name | A | wcag22 (`nameAndFieldFaults`): the words a control shows are in its accessible name, on every page. axe (`label-content-name-mismatch`). | Pass | Nothing. |
| 2.5.4 Motion actuation | A | source: nothing reacts to moving or tilting the device. | Pass | Nothing. |
| 2.5.7 Dragging movements | AA | source: no drag handlers. Review: a passage is chosen with the browser's own selection, which a drag makes but which a double or triple click, the keyboard (arrow keys with Shift), or the start and end positions on the source's page also make. | Pass | Nothing. |
| 2.5.8 Target size (minimum) | AA | axe (`target-size`) at 1280 and 390 px; screens (`targetFaults`) on every page at every size. | Pass | Nothing. |

## Understandable

| Criterion | Level | How it is checked | Result | What is left |
| --- | --- | --- | --- | --- |
| 3.1.1 Language of page | A | axe (`html-has-lang`, `html-lang-valid`); every page is `lang="en"`. | Pass | Nothing. |
| 3.1.2 Language of parts | AA | Review: everything POII itself writes is English. | Partly | The text of a source is shown as the person brought it in, in whatever language it is; POII does not know which, so a screen reader reads it with English rules. An optional language per source is an owner choice below. |
| 3.2.1 On focus | A | wcag22: focusing never changes the address. source: nothing navigates or sends a form on focus. | Pass | Nothing. |
| 3.2.2 On input | A | source: only three places change the page by themselves, each after a press the person makes: the export uploader opens the import once every file has arrived, the reading view's J and K keys move between marks, and Ctrl+Enter (Cmd+Enter) in Ask POII's message box sends it as Send does. Choosing an option never sends a form. | Pass | Nothing. |
| 3.2.3 Consistent navigation | AA | wcag22: the same menu, the same links in the same order, on every page that has a menu, desktop and phone. | Pass | Nothing. |
| 3.2.4 Consistent identification | AA | Review: one label per code (`apps/web/src/lib/labels.ts`, ADR-0014, guarded by `apps/web/test/labels.test.ts`); the same action has the same words on every page ("Share by link", "Delete record"). | Pass | Nothing. |
| 3.2.6 Consistent help | A | wcag22: the Glossary (POII's help) is in the menu, in the same place, on every page. | Pass | Nothing. |
| 3.3.1 Error identification | A | wcag22: adding a source with blank text and making a project with a blank name say what is wrong in an alert, and focus goes to it; a required field left empty is stopped by the browser, which says what it needs. Every form sent through `ActionForm` shows its problem the same way. | Pass | Nothing. |
| 3.3.2 Labels or instructions | A | axe (`label`, `select-name`, `aria-input-field-name`). Review: hints are tied to their fields; required fields are `required`. | Pass | Nothing. |
| 3.3.3 Error suggestion | AA | wcag22: the problems say how to put it right ("Paste some text or choose a file.", "Give the project a name."). Review: a problem shows plain words for its code (`explainCode`, `apps/web/src/lib/format.ts`), then each field the API found wrong. | Pass | Nothing. |
| 3.3.4 Error prevention (legal, financial, data) | AA | Review: deleting a record or a source needs a ticked "Yes, delete", removing a folder its own checkbox, removing a rule, a member or a backup a second step; changing the AI spending cap asks for the password; a restore goes only into an empty workspace and checks the whole file first. | Pass | Nothing. |
| 3.3.7 Redundant entry | A | wcag22: after a problem, what was typed stays. Review: no flow asks for the same thing twice; joining asks for the new password twice, which the criterion allows for security. | Pass | Nothing. |
| 3.3.8 Accessible authentication (minimum) | AA | wcag22: on the sign-in page the password can be pasted, the fields say `username` and `current-password` for password managers, and there is no picture, puzzle or code to copy. source: nothing blocks paste, copy or cut, and every password field says which password it wants. | Pass | Nothing. |

## Robust

| Criterion | Level | How it is checked | Result | What is left |
| --- | --- | --- | --- | --- |
| 4.1.2 Name, role, value | A | axe (`button-name`, `link-name`, `aria-*`, `nested-interactive`). wcag22: names hold the words shown; no name sits on an element that cannot carry one; ids pointed to are unique. Review: the menu's toggle says whether it is open (`aria-expanded`); the current page is `aria-current`; the reading text is a named `article` that takes focus. | Pass (fixed in this branch: on Replace a record, "Kind of evidence" shared its id with "In the role of", so its label named the other list; a source's text had its name on a `pre` with no role) | A screen-reader pass. |
| 4.1.3 Status messages | AA | wcag22: a form's problem is an `alert`. keyboard: the notice after a form takes focus. Review: that notice is a `status`; a running job's progress is a polite `status`. | Pass | A screen-reader pass would confirm what is announced. |

## Owner choices

1. **Item names in page titles (2.4.2).** Default: keep titling an item's pages by what they are ("Read · POII"). The criterion is met: the title says what the page is for. Putting the source's or record's name in the title would tell tabs and history entries apart, but it would also put names from private material into the browser's history, its tab list and the operating system's window list.
2. **Where the reading view's single keys are switched off (2.1.4).** Default: in the browser (local storage), which needs no change to the API or to a person's settings. The other way is a person's setting, kept by the API, so it follows them to every browser (an API change).
3. **The mark's side sheet on tablets and phones held sideways (2.4.11).** Default, as built here: the sheet takes its own room beside the text (at most 45% of the width, on a tablet and on a sideways phone, where the reading view's header also drops its frame so its title stays above the menu bar), so nothing is ever under it. The other way would be a sheet over the text that moves away while the header has focus.
4. **The shortest session an operator may set (2.2.1).** Default: leave the setting as it is (0 to 2,160 hours) and say in the operator's guide that under 20 hours the sign-in ends without warning. The other way: refuse a value under 20 hours, or warn before the session ends.
5. **The language of a source (3.1.2).** Default: nothing now. The other way: an optional language on each source, put on the reading text as `lang` (a contract and API change).
6. **A screen-reader pass.** Default: one session with NVDA on Windows and VoiceOver on an iPhone over the keyboard journey's steps, by a person, recorded here. Nothing automated replaces it.

## What is left

- A screen-reader pass (owner choice 6). The rows that rest on review (1.3.1, 4.1.2, 4.1.3) would be confirmed by it.
- 3.1.2 for the text people bring in (owner choice 5).
- Text-only zoom (1.4.4) has not been tried.
- The reviewed rows are not repeated by CI. Where a rule could be read from the code, it is in `wcag-source.test.ts`; the rest depend on review when the pages change.
