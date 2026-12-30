/** Query parameters that several analytics routes read the same way. Each reader answers the request itself and returns null when a value is refused. */
import type { Request, Response } from "express";
import { and, eq, inArray } from "drizzle-orm";
import { teams, userTeams } from "@shared/schema";
import { getPresetDateRange, type TimeframePreset } from "@shared/dashboard-timeframe";
import { db } from "../db";
import { getAuthorizationError } from "../helpers/auth-errors";
import { isUuid } from "../lib/validation-utils";
import { storage } from "../storage";
import { isSiteAdmin, type SessionUser } from "../utils/auth-helpers";

function refuse(res: Response, status: number, message: string): null {
  res.status(status).json({ message });
  return null;
}

/** The organization asked for, otherwise the caller's first one (read from the database, not the session). Access is NOT checked. */
export async function requestedOrganizationId(req: Request, res: Response, user: SessionUser): Promise<string | null> {
  const organizationId = req.query.organizationId as string | undefined;
  if (organizationId) return organizationId;
  if (isSiteAdmin(user)) return refuse(res, 400, "organizationId is required");

  const userOrgs = await storage.getUserOrganizations(user.id);
  if (userOrgs.length === 0) return refuse(res, 400, "organizationId is required - no organization membership");
  return userOrgs[0].organizationId;
}

/** SECURITY: is the athlete on an active team of the organization (IDOR protection) */
export async function isOnTeamOfOrganization(athleteId: string, organizationId: string): Promise<boolean> {
  const rows = await db
    .select({ userId: userTeams.userId })
    .from(userTeams)
    .innerJoin(teams, eq(userTeams.teamId, teams.id))
    .where(and(eq(userTeams.userId, athleteId), eq(teams.organizationId, organizationId), eq(userTeams.isActive, true)))
    .limit(1);
  return rows.length > 0;
}

/** Optional teamId, and athleteId within that team; the athlete must belong to the organization */
export async function teamAthleteFilter(req: Request, res: Response, organizationId: string | undefined) {
  const teamId = req.query.teamId as string | undefined;
  const athleteId = req.query.athleteId as string | undefined;

  if (teamId && !isUuid(teamId)) return refuse(res, 400, "Invalid teamId format");
  if (athleteId && !isUuid(athleteId)) return refuse(res, 400, "Invalid athleteId format");
  if (athleteId && !teamId) return refuse(res, 400, "athleteId requires teamId to be specified");
  if (athleteId) {
    if (!organizationId) return refuse(res, 400, "organizationId is required when filtering by athleteId");
    if (!(await isOnTeamOfOrganization(athleteId, organizationId))) {
      return refuse(res, 403, "Access denied - athlete does not belong to organization");
    }
  }
  return { teamId, athleteId };
}

/** Metric, team, limit and period of a ranking. Without a timeframe, or with 'all', there is no date filter. */
export function rankingQuery(req: Request, res: Response, defaultLimit: number) {
  // A repeated ?metric= arrives as an array
  const metric = typeof req.query.metric === "string" ? req.query.metric : undefined;
  if (!metric) return refuse(res, 400, "metric parameter is required");

  const teamId = req.query.teamId as string | undefined;
  const limitStr = req.query.limit as string | undefined;
  const limit = limitStr ? parseInt(limitStr, 10) : defaultLimit;
  if (isNaN(limit) || limit < 1 || limit > 100) return refuse(res, 400, "limit must be a number between 1 and 100");
  if (teamId && !isUuid(teamId)) return refuse(res, 400, "Invalid teamId format");

  const timeframe = req.query.timeframe as string | undefined;
  const dateFromStr = req.query.dateFrom as string | undefined;
  const dateToStr = req.query.dateTo as string | undefined;
  let startDate: Date | undefined;
  let endDate: Date | undefined;

  if (timeframe === 'custom') {
    if (!dateFromStr || !dateToStr) return refuse(res, 400, "dateFrom and dateTo are required when timeframe=custom");
    startDate = new Date(dateFromStr);
    endDate = new Date(dateToStr);
    if (isNaN(startDate.getTime()) || isNaN(endDate.getTime())) {
      return refuse(res, 400, "Invalid date format. Use ISO 8601 date format (YYYY-MM-DD)");
    }
  } else if (timeframe && timeframe !== 'all') {
    const validTimeframes: TimeframePreset[] = ['7d', '30d', '90d', '180d', '1y', 'ytd'];
    if (!validTimeframes.includes(timeframe as TimeframePreset)) {
      return refuse(res, 400, `Invalid timeframe. Must be one of: ${validTimeframes.join(', ')}, all, custom`);
    }
    ({ start: startDate, end: endDate } = getPresetDateRange(timeframe as TimeframePreset));
  }

  return { metric, filters: { teamId, startDate, endDate, limit } };
}

export const MAX_FILTER_IDS = 50; // Prevents DoS via excessive IN clause values in database queries

const VALID_GENDERS = ['Male', 'Female', 'Not Specified'];

// Birth year validation constants
const CURRENT_YEAR = new Date().getFullYear();
const MIN_BIRTH_YEAR = CURRENT_YEAR - 100; // Allows athletes up to 100 years old
const MAX_BIRTH_YEAR = CURRENT_YEAR + 10;  // Allows youth sports pre-registration (e.g., recruitment)

/** A comma-separated id list; undefined when the parameter is not sent */
export function idList(value: unknown): string[] | undefined {
  return value ? (value as string).split(',').map((id) => id.trim()).filter((id) => id.length > 0) : undefined;
}

/** Optional teamIds (of the organization, except for site admins) and genders (unknown ones are dropped, unless all are) */
export async function cohortFilter(req: Request, res: Response, user: SessionUser, organizationId: string) {
  const teamIds = idList(req.query.teamIds);
  if (teamIds && teamIds.length > 0) {
    if (teamIds.length > MAX_FILTER_IDS) return refuse(res, 400, `Too many team IDs. Maximum allowed is ${MAX_FILTER_IDS}.`);
    if (!teamIds.every(isUuid)) return refuse(res, 400, 'Invalid team IDs format. All IDs must be valid UUIDs.');

    if (!isSiteAdmin(user)) {
      const owned = await db
        .select({ id: teams.id })
        .from(teams)
        .where(and(eq(teams.organizationId, organizationId), inArray(teams.id, teamIds)));
      if (owned.length !== new Set(teamIds).size) {
        return refuse(res, 403, getAuthorizationError('Team access denied: one or more teams do not belong to your organization'));
      }
    }
  }

  const gendersParam = req.query.genders as string | undefined;
  const genders = gendersParam
    ? gendersParam.split(',').map((g) => g.trim()).filter((g) => VALID_GENDERS.includes(g))
    : undefined;
  if (genders?.length === 0) return refuse(res, 400, `Invalid gender values. Must be one of: ${VALID_GENDERS.join(', ')}`);

  return { teamIds, genders };
}

export function birthYearFilter(req: Request, res: Response) {
  const year = (value: unknown) => (value ? parseInt(value as string, 10) : undefined);
  const birthYearFrom = year(req.query.birthYearFrom);
  const birthYearTo = year(req.query.birthYearTo);

  if (birthYearFrom !== undefined && isNaN(birthYearFrom)) return refuse(res, 400, 'birthYearFrom must be a valid number');
  if (birthYearTo !== undefined && isNaN(birthYearTo)) return refuse(res, 400, 'birthYearTo must be a valid number');
  for (const value of [birthYearFrom, birthYearTo]) {
    if (value !== undefined && (value < MIN_BIRTH_YEAR || value > MAX_BIRTH_YEAR)) {
      return refuse(res, 400, `Birth year must be between ${MIN_BIRTH_YEAR} and ${MAX_BIRTH_YEAR}`);
    }
  }
  if (birthYearFrom !== undefined && birthYearTo !== undefined && birthYearFrom > birthYearTo) {
    return refuse(res, 400, 'birthYearFrom must be less than or equal to birthYearTo');
  }
  return { birthYearFrom, birthYearTo };
}
