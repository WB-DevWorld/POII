'use client';

import { useEffect } from 'react';

// "Check before it is sent" as a short sheet over the chat (ChatCheck.tsx) opens because Send was pressed: the button
// or the field that sent it is now under the sheet, hidden with the message box, so focus goes to the sheet, where the
// next Tab reaches Send (WCAG 2.4.3). The sheet needs tabIndex={-1}. Focus already in the sheet stays where it is.
export function CheckFocus({ target }: { target: string }) {
  useEffect(() => {
    const sheet = document.getElementById(target);
    if (sheet && !sheet.contains(document.activeElement)) sheet.focus({ preventScroll: true });
  }, [target]);
  return null;
}
