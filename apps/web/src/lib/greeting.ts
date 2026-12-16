// The person's name as the menu shows it. A plain function with no 'use client', so the menu and its tests share it.
// (Home greets no one, ADR-0023 open point 9; only the menu's account entry names the person.)

/**
 * The name to show. "Owner" is the name a single-owner install gives its owner until a real one is set: that is a
 * role, so it is left out rather than shown as a name.
 */
export function greetingName(displayName: string | null | undefined): string | null {
  const name = displayName?.trim();
  if (!name || name.toLowerCase() === 'owner') return null;
  return name;
}
