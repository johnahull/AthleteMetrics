import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import CompareRunsPage from '../compare-runs';

vi.mock('@/lib/auth', () => ({
  useAuth: () => ({
    user: { id: 'u', isSiteAdmin: false }, organizationContext: null, isLoading: false, organizationsLoading: false,
    userOrganizations: [{ organizationId: 'o', organizationName: 'Org', role: 'coach' }],
  }),
}));
vi.mock('@tanstack/react-query', () => ({ useQuery: () => ({ data: undefined, isLoading: false, isError: false }) }));
vi.mock('@/components/compare-runs/HeadToHead', () => ({ HeadToHead: () => null }));
vi.mock('@/components/compare-runs/FlyBoard', () => ({ FlyBoard: () => null }));
vi.mock('@/components/compare-runs/ScatterView', () => ({ ScatterView: () => null }));

const open = (name: string) => {
  const tab = screen.getByRole('tab', { name });
  fireEvent.mouseDown(tab, { button: 0 });
  fireEvent.click(tab);
};
const radio = (name: string) => screen.getByRole('radio', { name });

describe('Compare runs seconds or mph switch', () => {
  it('starts on the view default, then keeps the pick on every tab', () => {
    render(<CompareRunsPage />);
    expect(radio('Seconds')).toBeChecked();
    open('Speed by segment');
    expect(radio('mph')).toBeChecked();
    fireEvent.click(radio('Seconds'));
    open('Accel vs top speed');
    expect(radio('Seconds')).toBeChecked();
  });

  it('is not offered on the gap chart or the ghost race', () => {
    render(<CompareRunsPage />);
    for (const tab of ['Gap chart', 'Ghost race']) {
      open(tab);
      expect(screen.queryByRole('radio', { name: 'mph' })).not.toBeInTheDocument();
    }
  });
});
