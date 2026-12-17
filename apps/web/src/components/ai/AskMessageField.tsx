'use client';

// ADR-0020 §9: the message box of Ask POII. A plain textarea that a form posts as it is, so it works without JavaScript
// (there Enter starts a new line and Send sends); with it, Enter sends the form as the Send button does and Shift+Enter
// starts a new line (owner decision 35, lib/ai-ask-enter.ts), never while an input method is composing. That is an
// addition, never the only way: the Send button stays, and the line under the box says so. Its label is the page's, in
// the server markup (the message box draws it for screen readers only, with a placeholder that says what to write).
import type { KeyboardEvent } from 'react';
import { enterSends } from '@/lib/ai-ask-enter';

type Props = {
  id: string;
  /** The longest message (ASK_MESSAGE_MAX), handed in so this file loads no contracts. */
  maxLength: number;
  defaultValue?: string;
  describedBy?: string;
  className?: string;
  rows?: number;
  placeholder?: string;
};

export function AskMessageField({ id, maxLength, defaultValue, describedBy, className, rows = 4, placeholder }: Props) {
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const { key, shiftKey, altKey, isComposing, keyCode } = event.nativeEvent;
    if (!enterSends({ key, shiftKey, altKey, isComposing, keyCode })) return;
    event.preventDefault();
    // requestSubmit runs the form's own checks (an empty box is refused) and its submit handler, as Send does.
    event.currentTarget.form?.requestSubmit();
  };
  return (
    <textarea
      id={id}
      name="message"
      required
      maxLength={maxLength}
      rows={rows}
      placeholder={placeholder}
      defaultValue={defaultValue}
      aria-describedby={describedBy}
      className={className}
      onKeyDown={onKeyDown}
      data-testid="ask-message-field"
    />
  );
}
