/** The report's metrics that have no verified result. Renders nothing for data from before the field existed. */
export function MetricsWithoutResults({ codes, getLabel }: { codes?: string[]; getLabel: (code: string) => string }) {
  if (!codes || codes.length === 0) return null;
  return <p className="text-sm text-muted-foreground">No verified results for: {codes.map(getLabel).join(", ")}</p>;
}
