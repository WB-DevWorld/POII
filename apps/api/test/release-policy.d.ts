// Types for the release policy's classifier, .github/release-policy/check-coverage.mjs, which is plain JavaScript.
// settings-gated.test.ts imports it; only what that test uses is declared, as the module defines it.
declare module '*/release-policy/check-coverage.mjs' {
  /** risk-classes.json as loadPolicy() parses it: each gated class and the path globs it covers. */
  export interface Policy {
    gated: Array<{ class: string; paths: string[] }>;
  }
  export function loadPolicy(dir?: string): Policy;
  /** Gated classes whose globs match the path (empty means routine). */
  export function gatedClasses(file: string, policy: Policy): string[];
}
