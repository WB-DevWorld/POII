// Start's greeting (sketch 1). Plain functions with no 'use client', so the page, the client part and the unit tests
// share them.

/** "Good morning" before noon, "Good afternoon" until six, "Good evening" after; hours of the person's own clock. */
export function greetingFor(hour: number): string {
  if (hour >= 5 && hour < 12) return 'Good morning';
  if (hour >= 12 && hour < 18) return 'Good afternoon';
  return 'Good evening';
}

/**
 * The name to greet. "Owner" is the name a single-owner install gives its owner until a real one is set: that is a
 * role, so the greeting leaves it out rather than say "Good morning, Owner".
 */
export function greetingName(displayName: string | null | undefined): string | null {
  const name = displayName?.trim();
  if (!name || name.toLowerCase() === 'owner') return null;
  return name;
}
