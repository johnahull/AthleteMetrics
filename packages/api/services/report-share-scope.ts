/** A share of an individual report counts only for the athlete that report is about. */
import { sql } from "drizzle-orm";
import { reports, reportShares } from "@shared/schema/tables/reports";

/** The athlete an individual report was created for: config.athleteId, or the only entry of config.athleteIds. */
export function configuredAthlete(config: unknown): string | undefined {
  const { athleteId, athleteIds } = (config ?? {}) as { athleteId?: string; athleteIds?: string[] };
  return athleteId ?? (athleteIds?.length === 1 ? athleteIds[0] : undefined);
}

/** An individual report configured for an athlete may be shared with that athlete only. */
export function isShareableWith(report: { reportType: string; config: unknown }, athleteId: string): boolean {
  if (report.reportType !== "individual") return true;
  const own = configuredAthlete(report.config);
  return !own || own === athleteId;
}

/** isShareableWith as a WHERE condition for a query over reportShares joined to reports. */
export const shareIsForItsAthlete = sql`(${reports.reportType} <> 'individual' or coalesce(
  ${reports.config}->>'athleteId',
  case when jsonb_typeof(${reports.config}->'athleteIds') = 'array' then
    case when jsonb_array_length(${reports.config}->'athleteIds') = 1 then ${reports.config}->'athleteIds'->>0 end
  end,
  ${reportShares.athleteId}
) = ${reportShares.athleteId})`;
