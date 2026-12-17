/** Preserve causal metadata through method wrappers without an unbounded traversal. */
export function errorCauses(error: unknown): object[] {
  const causes: object[] = [];
  const seen = new Set<unknown>();
  let value = error;
  while (value && typeof value === 'object' && causes.length < 5 && !seen.has(value)) {
    causes.push(value);
    seen.add(value);
    value = (value as {cause?: unknown}).cause;
  }
  return causes;
}
