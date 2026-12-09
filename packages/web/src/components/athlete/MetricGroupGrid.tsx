import type { ReactNode } from 'react';
import { groupMetricCodes } from '@shared/metric-order';

const DEFAULT_GRID = 'grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6';
const HEADING_CLASS = 'text-lg font-semibold text-gray-900';

interface MetricGroupGridProps {
  codes: string[];
  /** { metric code: category } from useAvailableMetrics; built-in codes are placed by code, not category */
  categories: Record<string, string | null | undefined>;
  renderCard: (code: string) => ReactNode;
  /** Level of the group headings, one below the section heading above the grid */
  headingLevel: 2 | 3;
  /** 'builtin' (default): the fixed test order reports use. 'input': the order of `codes` (e.g. newest test first). */
  sortWithinGroup?: 'builtin' | 'input';
  /** Categories not known yet: show one flat grid so the cards do not jump when they arrive */
  loading?: boolean;
  gridClassName?: string;
}

/** Metric cards grouped by category in the same fixed group order as the reports. One group needs no heading. */
export function MetricGroupGrid({
  codes,
  categories,
  renderCard,
  headingLevel,
  sortWithinGroup = 'builtin',
  loading = false,
  gridClassName = DEFAULT_GRID,
}: MetricGroupGridProps) {
  if (codes.length === 0) return null;
  if (loading) return <div className={gridClassName}>{codes.map(renderCard)}</div>;

  const position = new Map(codes.map((code, i) => [code, i]));
  const groups = groupMetricCodes(codes, categories).map((g) => ({
    ...g,
    codes: sortWithinGroup === 'input' ? [...g.codes].sort((a, b) => (position.get(a) ?? 0) - (position.get(b) ?? 0)) : g.codes,
  }));

  if (groups.length === 1) {
    return (
      <div data-testid={`metric-group-${groups[0].group}`} className={gridClassName}>
        {groups[0].codes.map(renderCard)}
      </div>
    );
  }

  const Heading = `h${headingLevel}` as 'h2' | 'h3';
  return (
    <div className="space-y-6">
      {groups.map((g) => (
        <div key={g.group} data-testid={`metric-group-${g.group}`} className="space-y-3">
          <Heading className={HEADING_CLASS}>{g.label}</Heading>
          <div className={gridClassName}>{g.codes.map(renderCard)}</div>
        </div>
      ))}
    </div>
  );
}
