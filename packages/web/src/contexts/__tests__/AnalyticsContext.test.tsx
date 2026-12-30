/**
 * Which settings survive a change of analysis type, through the real AnalyticsProvider reducer
 */
import { describe, it, expect } from 'vitest';
import type { ReactNode } from 'react';
import { act, renderHook } from '@testing-library/react';
import type { AnalysisType } from '@shared/analytics-types';
import { AnalyticsProvider, useAnalyticsContext } from '../AnalyticsContext';

const wrapper = ({ children }: { children: ReactNode }) => (
  <AnalyticsProvider organizationId="org-1">{children}</AnalyticsProvider>
);

const filters = {
  athleteIds: ['athlete-1'],
  teams: ['team-1'],
  genders: ['Female' as const],
  birthYearFrom: 2005,
  birthYearTo: 2008,
};
const kept = { organizationId: 'org-1', genders: ['Female'], birthYearFrom: 2005, birthYearTo: 2008 };

function setup() {
  const { result } = renderHook(() => useAnalyticsContext(), { wrapper });
  act(() => {
    result.current.dispatch({ type: 'SET_FILTERS', payload: filters });
    result.current.dispatch({ type: 'SET_METRICS', payload: { primary: 'VERTICAL_JUMP', additional: ['RSI'] } });
    result.current.dispatch({ type: 'SET_SELECTED_ATHLETE_IDS', payload: ['athlete-1'] });
  });
  const changeType = (type: AnalysisType) =>
    act(() => result.current.dispatch({ type: 'SET_ANALYSIS_TYPE', payload: type }));
  return { result, changeType };
}

describe('AnalyticsContext analysis type changes', () => {
  it('keeps everything compatible between individual and multi-athlete', () => {
    const { result, changeType } = setup();
    changeType('intra_group');
    expect(result.current.state.filters).toEqual({ organizationId: 'org-1', ...filters });
    expect(result.current.state.metrics).toEqual({ primary: 'VERTICAL_JUMP', additional: ['RSI'] });
    expect(result.current.state.selectedAthleteIds).toEqual([]);
  });

  it('drops athlete and team filters and extra metrics on entering multi-group', () => {
    const { result, changeType } = setup();
    changeType('multi_group');
    expect(result.current.state.filters).toEqual(kept);
    expect(result.current.state.metrics).toEqual({ primary: 'VERTICAL_JUMP', additional: [] });
    expect(result.current.state.selectedAthleteIds).toEqual([]);
  });

  it('replaces a trends timeframe on entering multi-group', () => {
    const { result, changeType } = setup();
    act(() => result.current.dispatch({ type: 'SET_TIMEFRAME', payload: { type: 'trends' } }));
    changeType('multi_group');
    expect(result.current.state.timeframe).toEqual({ type: 'best', period: 'all_time' });
  });

  it('keeps filters and primary metric on leaving multi-group', () => {
    const { result, changeType } = setup();
    changeType('multi_group');
    changeType('individual');
    expect(result.current.state.filters).toEqual(kept);
    expect(result.current.state.metrics.primary).toBe('VERTICAL_JUMP');
  });
});
