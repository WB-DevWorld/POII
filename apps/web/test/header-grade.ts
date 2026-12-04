// The grade a header scanner would give one response, from its headers alone (ADR-0015 Targets, Security: "security
// headers rated A"). The criteria are those the public scanners share (securityheaders.com, Mozilla's HTTP
// Observatory), not either one's exact scoring, which neither publishes in full. Six criteria:
//   Content-Security-Policy    enforced (Report-Only does not count) and restricting scripts: script-src, or
//                              default-src when there is none, allows no inline script ('unsafe-inline' counts unless
//                              a nonce or a hash is present, which makes browsers ignore it) and no script from just
//                              anywhere ('*', or a bare scheme such as https: or data:, unless 'strict-dynamic' with a
//                              nonce or hash makes browsers ignore those too).
//   Strict-Transport-Security  max-age of at least 180 days.
//   X-Content-Type-Options     nosniff.
//   Framing                    frame-ancestors in an enforced policy, or X-Frame-Options DENY or SAMEORIGIN.
//   Referrer-Policy            one that never sends the full address to another site: no-referrer, same-origin,
//                              strict-origin or strict-origin-when-cross-origin (the last one a browser knows wins).
//   Permissions-Policy         present, with at least one feature.
// All six give A; each one missing costs a grade (B, C, D, E), five or six give F. A+ is A with no warning:
// 'unsafe-eval' for scripts, plugins not switched off (object-src, or default-src when there is none, other than
// 'none'), or HSTS under a year.
// Used by test/security.spec.ts against the built app, configured as staging runs it (an https WEB_BASE_URL).

export type Grade = 'A+' | 'A' | 'B' | 'C' | 'D' | 'E' | 'F';
export type HeaderGrade = { grade: Grade; missing: string[]; warnings: string[] };

const HALF_YEAR = 15_552_000;
const YEAR = 31_536_000;
const PRIVATE_REFERRER_POLICIES = ['no-referrer', 'same-origin', 'strict-origin', 'strict-origin-when-cross-origin'];
const KNOWN_REFERRER_POLICIES = [...PRIVATE_REFERRER_POLICIES, 'no-referrer-when-downgrade', 'origin', 'origin-when-cross-origin', 'unsafe-url'];
const GRADES: Grade[] = ['A', 'B', 'C', 'D', 'E', 'F'];

/** One policy's directives by name (the first of a repeated directive counts, as in browsers). */
function directivesOf(policy: string): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const part of policy.split(';')) {
    const [name, ...values] = part.trim().split(/\s+/);
    if (name && !map.has(name.toLowerCase())) map.set(name.toLowerCase(), values);
  }
  return map;
}

/** The sources that decide for a kind of content: its own directive, else default-src, else none (anything goes). */
function sourcesFor(policy: Map<string, string[]>, directive: string): string[] | undefined {
  return policy.get(directive) ?? policy.get('default-src');
}

/** Whether a source list keeps out inline scripts and scripts from anywhere. */
function restrictsScripts(sources: string[] | undefined): boolean {
  if (!sources) return false;
  const lower = sources.map(source => source.toLowerCase());
  const nonceOrHash = lower.some(source => /^'(nonce|sha256|sha384|sha512)-/.test(source));
  const strictDynamic = nonceOrHash && lower.includes("'strict-dynamic'");
  if (lower.includes("'unsafe-inline'") && !nonceOrHash) return false;
  const anywhere = lower.some(source => source === '*' || /^[a-z][a-z0-9+.-]*:$/.test(source));
  return !anywhere || strictDynamic;
}

/**
 * Grades the headers of one response.
 * @param headers header names in lower case (as Playwright gives them); a repeated header joined by ", " or a newline
 */
export function gradeHeaders(headers: Record<string, string | undefined>): HeaderGrade {
  const missing: string[] = [];
  const warnings: string[] = [];
  // Several policies arrive comma-separated (or one per line); a response must satisfy each of them.
  const policies = (headers['content-security-policy'] ?? '').split(/[,\n]/).map(p => p.trim()).filter(Boolean).map(directivesOf);

  if (policies.length === 0) missing.push('Content-Security-Policy');
  else if (!policies.some(policy => restrictsScripts(sourcesFor(policy, 'script-src')))) {
    missing.push('Content-Security-Policy that keeps out inline scripts and scripts from anywhere');
  }
  if (policies.some(policy => (sourcesFor(policy, 'script-src') ?? []).some(source => source.toLowerCase() === "'unsafe-eval'"))) {
    warnings.push("scripts may use eval ('unsafe-eval')");
  }
  if (policies.length > 0 && !policies.some(policy => (sourcesFor(policy, 'object-src') ?? []).join(' ').toLowerCase() === "'none'")) {
    warnings.push("plugins are not switched off (object-src 'none')");
  }

  const hsts = headers['strict-transport-security'];
  const maxAge = Number(/(?:^|;)\s*max-age\s*=\s*"?(\d+)"?/i.exec(hsts ?? '')?.[1] ?? NaN);
  if (!hsts) missing.push('Strict-Transport-Security');
  else if (!(maxAge >= HALF_YEAR)) missing.push('Strict-Transport-Security with a max-age of at least 180 days');
  else if (maxAge < YEAR) warnings.push('Strict-Transport-Security max-age under a year');

  if ((headers['x-content-type-options'] ?? '').trim().toLowerCase() !== 'nosniff') missing.push('X-Content-Type-Options: nosniff');

  const frameOptions = (headers['x-frame-options'] ?? '').trim().toUpperCase();
  if (!policies.some(policy => policy.has('frame-ancestors')) && frameOptions !== 'DENY' && frameOptions !== 'SAMEORIGIN') {
    missing.push('frame-ancestors or X-Frame-Options');
  }

  const referrer = (headers['referrer-policy'] ?? '').split(/[,\n]/).map(value => value.trim().toLowerCase()).filter(value => KNOWN_REFERRER_POLICIES.includes(value)).pop();
  if (!referrer) missing.push('Referrer-Policy');
  else if (!PRIVATE_REFERRER_POLICIES.includes(referrer)) missing.push(`Referrer-Policy that keeps the address private (not ${referrer})`);

  if (!/[a-z-]+=/i.test(headers['permissions-policy'] ?? '')) missing.push('Permissions-Policy');

  const grade = GRADES[Math.min(missing.length, GRADES.length - 1)]!;
  return { grade: grade === 'A' && warnings.length === 0 ? 'A+' : grade, missing, warnings };
}
