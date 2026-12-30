import { describe, it, expect } from 'vitest';
import type { WellnessTemplate } from '@shared/wellness-types';
import { scoreTeam } from '../wellness-team-score';

const template = (
  id: string,
  scaleMax: number,
  statusConfig?: Record<string, unknown>,
  questionCount = 1,
  scaleMin = 1
) => ({
  id,
  config: {
    questions: Array.from({ length: questionCount }, (_, i) => ({
      id: `q${i}`, type: 'scale', label: `Q${i}`, scaleMin, scaleMax, required: true,
    })),
    ...(statusConfig && { statusConfig: { injuryQuestionIds: [], injuryOverride: true, ...statusConfig } }),
  },
}) as unknown as WellnessTemplate;

const energy = template('energy', 10, { scaleOrientation: 'higher_is_better', redThreshold: 3, yellowThreshold: 7 });
const fatigue = template('fatigue', 10, { scaleOrientation: 'lower_is_better', redThreshold: 8, yellowThreshold: 5 });
const entries = (t: WellnessTemplate, ...scores: number[]) => scores.map(score => ({ score, template: t }));

describe('scoreTeam', () => {
  it('keeps the raw average, scale and thresholds when the team answered one template', () => {
    expect(scoreTeam(entries(fatigue, 8, 9), entries(fatigue, 3))).toEqual({
      teamStatus: 'red', teamAverageScore: 8.5, scaleMax: 10, trend: 'down',
    });
    expect(scoreTeam(entries(energy, 7), entries(energy, 3))).toEqual({
      teamStatus: 'yellow', teamAverageScore: 7, scaleMax: 10, trend: 'up',
    });
    const sum = template('sum', 5, { scaleOrientation: 'lower_is_better', calculationMethod: 'sum', redThreshold: 16, yellowThreshold: 12 }, 4);
    expect(scoreTeam(entries(sum, 13), [])).toEqual({
      teamStatus: 'yellow', teamAverageScore: 13, scaleMax: 20, trend: 'stable',
    });
  });

  it('keeps green on a scale of 10 without scores or without a status configuration', () => {
    expect(scoreTeam([], [])).toEqual({ teamStatus: 'green', teamAverageScore: null, scaleMax: 10, trend: 'stable' });
    expect(scoreTeam(entries(template('plain', 5), 1), [])).toEqual({
      teamStatus: 'green', teamAverageScore: 1, scaleMax: 10, trend: 'stable',
    });
  });

  it('scores mixed templates on one 0-10 scale where higher is better, in any order', () => {
    const good = [...entries(energy, 10), ...entries(fatigue, 1)];
    const bad = [...entries(energy, 1), ...entries(fatigue, 10)];
    for (const order of [(e: typeof good) => e, (e: typeof good) => [...e].reverse()]) {
      expect(scoreTeam(order(good), order(bad))).toEqual({
        teamStatus: 'green', teamAverageScore: 10, scaleMax: 10, trend: 'up',
      });
      expect(scoreTeam(order(bad), order(good))).toEqual({
        teamStatus: 'red', teamAverageScore: 0, scaleMax: 10, trend: 'down',
      });
    }
  });

  it('gives mixed templates the status they share on their own thresholds', () => {
    const outOf5 = template('five', 5, { scaleOrientation: 'higher_is_better', redThreshold: 2, yellowThreshold: 3 });
    expect(scoreTeam([...entries(energy, 6), ...entries(fatigue, 6), ...entries(outOf5, 3)], []).teamStatus).toBe('yellow');
  });

  it('compares days on the common scale when the team changed template', () => {
    expect(scoreTeam(entries(energy, 9), entries(fatigue, 9))).toEqual({
      teamStatus: 'green', teamAverageScore: 9, scaleMax: 10, trend: 'up',
    });
  });
});
