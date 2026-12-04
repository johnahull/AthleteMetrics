/**
 * Schema Constants
 *
 * Constants used across the database schema and validation.
 */

import { SELECTABLE_AI_MODEL_KEYS } from '../ai-models';

// AI Coaching Insights constants
export const MAX_INSIGHTS_LENGTH = 10000;

// Metric type constants (legacy compatibility)
export const MetricType = {
  FLY10_TIME: 'FLY10_TIME',
  FLY10_TIME_RI5: 'FLY10_TIME_RI5',
  FLY10_TIME_RI10: 'FLY10_TIME_RI10',
  FLY10_TIME_RI15: 'FLY10_TIME_RI15',
  FLY10_TIME_RI30: 'FLY10_TIME_RI30',
  FLY10M_TIME: 'FLY10M_TIME',
  FLY20_TIME: 'FLY20_TIME',
  VERTICAL_JUMP: 'VERTICAL_JUMP',
  AGILITY_505_M: 'AGILITY_505_M',
  AGILITY_505_M_L: 'AGILITY_505_M_L',
  AGILITY_505_M_R: 'AGILITY_505_M_R',
  AGILITY_505_YD: 'AGILITY_505_YD',
  AGILITY_505_YD_L: 'AGILITY_505_YD_L',
  AGILITY_505_YD_R: 'AGILITY_505_YD_R',
  AGILITY_5105: 'AGILITY_5105',
  AGILITY_5105_L: 'AGILITY_5105_L',
  AGILITY_5105_R: 'AGILITY_5105_R',
  AGILITY_COD_DEFICIT_M: 'AGILITY_COD_DEFICIT_M',
  AGILITY_COD_DEFICIT_YD: 'AGILITY_COD_DEFICIT_YD',
  AGILITY_COD_DEFICIT_M_INTERP: 'AGILITY_COD_DEFICIT_M_INTERP',
  T_TEST: 'T_TEST',
  DASH_5YD: 'DASH_5YD',
  DASH_10YD: 'DASH_10YD',
  DASH_20YD: 'DASH_20YD',
  DASH_30YD: 'DASH_30YD',
  DASH_40YD: 'DASH_40YD',
  DASH_50YD: 'DASH_50YD',
  DASH_60YD: 'DASH_60YD',
  DASH_10M: 'DASH_10M',
  DASH_20M: 'DASH_20M',
  DASH_30M: 'DASH_30M',
  DASH_40M: 'DASH_40M',
  TOP_SPEED: 'TOP_SPEED',
  TOP_SPEED_MPH: 'TOP_SPEED_MPH',
  RSI: 'RSI',
} as const;

// Note: There's also a MetricType type alias in types.ts for the metricTypeEnum

// Valid metrics for analytics with optimization hints
// Defines metric types: lower_is_better, higher_is_better, tracking
export const VALID_METRICS = [
  { key: 'FLY10_TIME', metricType: 'lower_is_better' },
  { key: 'FLY10M_TIME', metricType: 'lower_is_better' },
  { key: 'VERTICAL_JUMP', metricType: 'higher_is_better' },
  { key: 'AGILITY_505_M', metricType: 'lower_is_better' },
  { key: 'AGILITY_505_M_L', metricType: 'lower_is_better' },
  { key: 'AGILITY_505_M_R', metricType: 'lower_is_better' },
  { key: 'AGILITY_505_YD', metricType: 'lower_is_better' },
  { key: 'AGILITY_505_YD_L', metricType: 'lower_is_better' },
  { key: 'AGILITY_505_YD_R', metricType: 'lower_is_better' },
  { key: 'AGILITY_5105', metricType: 'lower_is_better' },
  { key: 'AGILITY_5105_L', metricType: 'lower_is_better' },
  { key: 'AGILITY_5105_R', metricType: 'lower_is_better' },
  { key: 'AGILITY_COD_DEFICIT_M', metricType: 'lower_is_better' },
  { key: 'AGILITY_COD_DEFICIT_YD', metricType: 'lower_is_better' },
  { key: 'AGILITY_COD_DEFICIT_M_INTERP', metricType: 'lower_is_better' },
  { key: 'T_TEST', metricType: 'lower_is_better' },
  { key: 'DASH_5YD', metricType: 'lower_is_better' },
  { key: 'DASH_10YD', metricType: 'lower_is_better' },
  { key: 'DASH_20YD', metricType: 'lower_is_better' },
  { key: 'DASH_30YD', metricType: 'lower_is_better' },
  { key: 'DASH_40YD', metricType: 'lower_is_better' },
  { key: 'DASH_10M', metricType: 'lower_is_better' },
  { key: 'DASH_20M', metricType: 'lower_is_better' },
  { key: 'DASH_30M', metricType: 'lower_is_better' },
  { key: 'DASH_40M', metricType: 'lower_is_better' },
  { key: 'RSI', metricType: 'higher_is_better' },
  { key: 'TOP_SPEED', metricType: 'higher_is_better' },
  { key: 'HEIGHT', metricType: 'tracking' },
  { key: 'WEIGHT', metricType: 'tracking' },
] as const;

// Team level constants
export const TeamLevel = {
  CLUB: "Club",
  HS: "HS",
  COLLEGE: "College",
} as const;

// Gender constants
export const Gender = {
  MALE: "Male",
  FEMALE: "Female",
  NOT_SPECIFIED: "Not Specified",
} as const;

// Soccer position constants
export const SoccerPosition = {
  FORWARD: "F",
  MIDFIELDER: "M",
  DEFENDER: "D",
  GOALKEEPER: "GK",
} as const;

// Sport constants
export const Sport = {
  SOCCER: "Soccer",
} as const;

export const AVAILABLE_SPORTS = Object.values(Sport);

// User role constants
export const UserRole = {
  ATHLETE: "athlete",
  COACH: "coach",
  ADMIN: "admin",
} as const;

// Invitation constants
export const INVITATION_PENDING_PASSWORD = 'INVITATION_PENDING';

// Organization role constants
export const OrganizationRole = {
  ADMIN: "admin",
  COACH: "coach",
  ATHLETE: "athlete",
} as const;

// Organization type constants
export const OrganizationType = {
  YOUTH: 'youth',
  HIGH_SCHOOL: 'high_school',
  COLLEGE: 'college',
  CLUB: 'club',
  PRIVATE_FACILITY: 'private_facility',
  ELITE_ACADEMY: 'elite_academy',
} as const;

// AI Model constants - derived from packages/shared/ai-models.ts
export const AI_MODELS = SELECTABLE_AI_MODEL_KEYS;
