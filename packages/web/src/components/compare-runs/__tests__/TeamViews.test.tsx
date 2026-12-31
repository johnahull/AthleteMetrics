import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { FlyBoard } from '../FlyBoard';

const fly = (value: string, runId: string) => ({
  metric: 'FLY10_TIME', value, date: '2026-12-01', source: 'device', runIndex: null, runAt: null, age: 15,
  calculationMetadata: { runId }, importBatchId: null, isVerified: true, organizationId: 'o', notes: null,
});

vi.mock('@/lib/run-comparison-api', () => ({
  useTeamOptions: () => [['all', 'All athletes']],
  useFlyBoard: () => ({
    data: { dates: ['2026-12-01'], date: '2026-12-01', athletes: [{ id: 'a', name: 'Ann', gender: null, rows: [fly('1.100', 'r1'), fly('1.050', 'r2')] }] },
    isLoading: false, isError: false,
  }),
}));

describe('FlyBoard', () => {
  it('shows reps fastest first, best, average and no spread under 3 reps', () => {
    render(<FlyBoard organizationId="o" />);
    const row = within(screen.getByRole('row', { name: /Ann/ }));
    expect(row.getAllByRole('cell').map(c => c.textContent)).toEqual(['1.051.10', '1.05', '1.08', '19.5', '—under 3 reps']);
  });
});
