import { describe, it, expect, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useMeasurementForm } from '../use-measurement-form';

const team = (teamId: string) => ({ teamId, teamName: teamId, season: '2024', organizationId: 'o', organizationName: 'O' });

async function fetchTeams(response: () => Promise<unknown>) {
  const fetchMock = vi.fn(response);
  vi.stubGlobal('fetch', fetchMock);
  const form = { setValue: vi.fn() };
  const { result } = renderHook(() => useMeasurementForm(form as any));
  await act(() => result.current.fetchActiveTeams('athlete-1', '2024-01-15'));
  return { fetchMock, form, result };
}
const ok = (teams: unknown) => async () => ({ ok: true, json: async () => teams });

describe('useMeasurementForm fetchActiveTeams', () => {
  it('fills in the only active team', async () => {
    const { fetchMock, form, result } = await fetchTeams(ok([team('t1')]));
    expect(fetchMock.mock.calls[0]).toEqual([
      '/api/athletes/athlete-1/active-teams?date=2024-01-15',
      { signal: expect.any(AbortSignal) },
    ]);
    expect(form.setValue).toHaveBeenCalledWith('teamId', 't1');
    expect(form.setValue).toHaveBeenCalledWith('season', '2024');
    expect(result.current.showTeamOverride).toBe(false);
    expect(result.current.isLoadingTeams).toBe(false);
  });

  it('asks for a choice when there are several teams', async () => {
    const { form, result } = await fetchTeams(ok([team('t1'), team('t2')]));
    expect(form.setValue).toHaveBeenCalledWith('teamId', '');
    expect(result.current.showTeamOverride).toBe(true);
    expect(result.current.activeTeams).toHaveLength(2);
  });

  it.each([
    ['a failed response', async () => ({ ok: false, status: 500 })],
    ['a network error', async () => { throw new Error('offline'); }],
    ['a non-array body', ok({})],
  ])('leaves no team after %s', async (_name, response) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { form, result } = await fetchTeams(response);
    expect(form.setValue).toHaveBeenCalledWith('teamId', '');
    expect(result.current.activeTeams).toEqual([]);
    expect(result.current.isLoadingTeams).toBe(false);
  });
});
