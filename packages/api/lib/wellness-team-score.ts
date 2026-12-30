/**
 * Overall wellness score of a team whose athletes may have answered different templates.
 */

import type { WellnessTemplate } from "@shared/wellness-types";
import { calculateTrend, getDefaultStatusConfig } from "@shared/wellness-status-utils";
import { getStatusConfig, hasValidStatusConfig } from "./wellness-type-guards";

export interface ScoredEntry {
  score: number;
  template: WellnessTemplate;
}

interface TeamScore {
  teamStatus: 'red' | 'yellow' | 'green';
  teamAverageScore: number | null;
  scaleMax: number;
  trend: 'up' | 'down' | 'stable';
}

const COMMON_MAX = 10;

const mean = (values: number[]) => values.reduce((sum, v) => sum + v, 0) / values.length;
const configOf = (template: WellnessTemplate) => (hasValidStatusConfig(template) ? getStatusConfig(template) : null);
const scaleQuestionsOf = (template: WellnessTemplate) =>
  template.config.questions.flatMap(q => (q.type === 'scale' ? [q] : []));
const usesOneTemplate = (entries: ScoredEntry[]) => new Set(entries.map(e => e.template.id)).size <= 1;

/** The entry's score and its own template's thresholds, on a scale of 0-10 where higher is better. */
function toCommonScale({ score, template }: ScoredEntry) {
  const config = configOf(template) ?? getDefaultStatusConfig(template);
  const scales = scaleQuestionsOf(template);
  const parts = config.calculationMethod === 'sum' ? 1 : scales.length;
  const min = scales.reduce((sum, q) => sum + q.scaleMin, 0) / parts;
  const max = scales.reduce((sum, q) => sum + q.scaleMax, 0) / parts;
  const convert = (value: number) =>
    (COMMON_MAX * (config.scaleOrientation === 'lower_is_better' ? max - value : value - min)) / (max - min);
  return {
    // A sum with unanswered questions can fall below the minimum
    score: Math.min(COMMON_MAX, Math.max(0, convert(score))),
    red: convert(config.redThreshold),
    yellow: convert(config.yellowThreshold),
  };
}

function statusFor(
  average: number,
  config: { scaleOrientation: string; redThreshold: number; yellowThreshold: number }
): TeamScore['teamStatus'] {
  const reaches = (threshold: number) =>
    config.scaleOrientation === 'higher_is_better' ? average <= threshold : average >= threshold;
  return reaches(config.redThreshold) ? 'red' : reaches(config.yellowThreshold) ? 'yellow' : 'green';
}

function scoreCurrent(current: ScoredEntry[]): Omit<TeamScore, 'trend'> {
  if (current.length === 0) return { teamStatus: 'green', teamAverageScore: null, scaleMax: COMMON_MAX };

  if (!usesOneTemplate(current)) {
    const common = current.map(toCommonScale);
    const teamAverageScore = mean(common.map(c => c.score));
    const teamStatus = statusFor(teamAverageScore, {
      scaleOrientation: 'higher_is_better',
      redThreshold: mean(common.map(c => c.red)),
      yellowThreshold: mean(common.map(c => c.yellow)),
    });
    return { teamStatus, teamAverageScore, scaleMax: COMMON_MAX };
  }

  const { template } = current[0];
  const teamAverageScore = mean(current.map(e => e.score));
  const config = configOf(template);
  if (!config) return { teamStatus: 'green', teamAverageScore, scaleMax: COMMON_MAX };
  const scales = scaleQuestionsOf(template);
  return {
    teamStatus: statusFor(teamAverageScore, config),
    teamAverageScore,
    scaleMax: scales[0].scaleMax * (config.calculationMethod === 'sum' ? scales.length : 1),
  };
}

/** 'up' means improving. */
function trendOf(current: ScoredEntry[], previous: ScoredEntry[]): TeamScore['trend'] {
  const all = [...current, ...previous];
  if (!usesOneTemplate(all)) {
    return calculateTrend(current.map(e => toCommonScale(e).score), previous.map(e => toCommonScale(e).score));
  }
  const trend = calculateTrend(current.map(e => e.score), previous.map(e => e.score));
  if (trend === 'stable' || configOf(all[0].template)?.scaleOrientation !== 'lower_is_better') return trend;
  return trend === 'up' ? 'down' : 'up';
}

/**
 * One template: the raw average with that template's scale, thresholds and direction. Several templates: every entry
 * is converted to a common scale of 0-10 (higher is better) and compared with the average of the converted thresholds.
 */
export function scoreTeam(current: ScoredEntry[], previous: ScoredEntry[]): TeamScore {
  return { ...scoreCurrent(current), trend: trendOf(current, previous) };
}
