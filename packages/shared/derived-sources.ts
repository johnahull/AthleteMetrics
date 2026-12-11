/**
 * calculationConfig.alternativeSources: a source code of a same_date derived metric (key) can also be fed by other metric
 * codes (values). The alternatives must be in the metric's dependentMetrics too, so that writing any of them triggers the
 * calculation. The admin form derives dependentMetrics from the formula alone, so the server adds the alternatives back.
 */
/** Keys of alternativeSources that are not in dependentMetrics (case-insensitive): the stored config no longer fits the dependents. */
export function alternativeKeysMissingFrom(
  dependentMetrics: string[],
  config: { alternativeSources?: Record<string, string[]> } | null | undefined
): string[] {
  const have = new Set(dependentMetrics.map((d) => d.toUpperCase()));
  return Object.keys(config?.alternativeSources ?? {}).filter((k) => !have.has(k.toUpperCase()));
}

export function withAlternativeSources(
  dependentMetrics: string[],
  config: { alternativeSources?: Record<string, string[]> } | null | undefined
): string[] {
  const result = [...dependentMetrics];
  const have = new Set(result.map((d) => d.toUpperCase()));
  for (const codes of Object.values(config?.alternativeSources ?? {})) {
    for (const code of codes) {
      if (!have.has(code.toUpperCase())) {
        have.add(code.toUpperCase());
        result.push(code);
      }
    }
  }
  return result;
}
