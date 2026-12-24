// Owner decision 35 (2026-12-15): in Ask POII's message box (components/ai/AskMessageField), Enter sends and
// Shift+Enter starts a new line. A file of its own, with no imports, so the client field loads nothing else
// (unit-tested in test/ai-ask.test.ts).

/** The parts of a key press the message box reads (a KeyboardEvent has them all). */
export type EnterPress = { key: string; shiftKey: boolean; altKey: boolean; isComposing: boolean; keyCode?: number };

/**
 * Whether a key press in the message box sends it: Enter does, and Ctrl+Enter and Cmd+Enter as before; Shift+Enter
 * starts a new line instead. Never while an input method is composing: the Enter that ends a word there is the input
 * method's (Safari reports it as key code 229 with isComposing false). Alt+Enter is left to the browser.
 */
export function enterSends(press: EnterPress): boolean {
  return press.key === 'Enter' && !press.shiftKey && !press.altKey && !press.isComposing && press.keyCode !== 229;
}
