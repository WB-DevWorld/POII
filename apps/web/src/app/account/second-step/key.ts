/** The key out of an `otpauth://` address, in groups of four, as people type it into an app; null when it is not one. */
export function keyOf(uri: string): string | null {
  if (!uri.startsWith('otpauth://totp/')) return null;
  const secret = new URLSearchParams(uri.slice(uri.indexOf('?') + 1)).get('secret');
  return secret && /^[A-Z2-7]{16,128}$/.test(secret) ? secret.match(/.{1,4}/g)!.join(' ') : null;
}
