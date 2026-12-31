import React, { useState } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import { PeerComparisonFilters } from '../PeerComparisonFilters';
import type { PeerFilterCriteria } from '@/hooks/usePeerComparison';

vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: { id: 'u1', athleteId: 'u1' } }) }));
const queries: Array<{ queryKey: unknown[]; queryFn: () => Promise<unknown> }> = [];
vi.mock('@tanstack/react-query', () => ({ useQuery: (query: (typeof queries)[number]) => (queries.push(query), { data: [] }) }));

function Harness() {
  const [filters, setFilters] = useState<PeerFilterCriteria>({});
  return (
    <PeerComparisonFilters
      filters={filters}
      scope="global"
      onFilterChange={(next) => setFilters((old) => ({ ...old, ...next }))}
      onScopeChange={() => {}}
      onClearFilters={() => setFilters({})}
    />
  );
}

describe('PeerComparisonFilters', () => {
  it('keeps the age input while it is typed into', () => {
    render(<Harness />);
    const input = screen.getByTestId('input-age-min');
    input.focus();

    fireEvent.change(input, { target: { value: '1' } });

    expect(screen.getByTestId('input-age-min')).toBe(input);
    expect(input).toHaveFocus();
  });

  it('asks for the athlete\'s teams on a day, as the route requires', async () => {
    const fetch = vi.fn(async () => ({ ok: true, json: async () => [] }));
    vi.stubGlobal('fetch', fetch);
    render(<Harness />);

    await queries.find((q) => String(q.queryKey[0]).includes('active-teams'))!.queryFn();

    expect(fetch).toHaveBeenCalledWith(expect.stringMatching(/active-teams\?date=\d{4}-\d{2}-\d{2}$/), expect.anything());
    vi.unstubAllGlobals();
  });
});
