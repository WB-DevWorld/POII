// PostgreSQL error fields that name the schema, never the data: the SQLSTATE code and the constraint name. Read by the
// exception filter (409 and 400 answers) and by error tracking (ADR-0015 §8). The error's message and detail are never
// read here: they can quote row values.

/** Postgres errors arrive directly or wrapped (DrizzleQueryError.cause). */
export function pgCode(e: unknown): string | undefined {
  for (let current = e, depth = 0; current && typeof current === 'object' && depth < 3; current = (current as { cause?: unknown }).cause, depth++) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) return code;
  }
  return undefined;
}

export function pgConstraint(e: unknown): string | undefined {
  for (let current = e, depth = 0; current && typeof current === 'object' && depth < 3; current = (current as { cause?: unknown }).cause, depth++) {
    const constraint = (current as { constraint?: unknown }).constraint;
    if (typeof constraint === 'string') return constraint;
  }
  return undefined;
}
