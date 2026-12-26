/**
 * Deletes the accounts that "mark paid" made for children under 13 whose parent never gave consent (AM-FEAT-038):
 * without consent, their data must not stay. Part of the hourly evaluation request job. What stays, when it was marked
 * paid and not waived, is a note for a refund: the parent email and the date (evaluation_refund_checks).
 */

import { and, eq, inArray, is, isNotNull, notExists, or, sql, type SQL } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { db } from "../db";
import * as schema from "@shared/schema";
import { COPPA_ACTIONS } from "@shared/coppa-utils";
import { storage } from "../storage";
import { coppaService } from "./coppa-service";
import type { Transaction } from "./session-changes";

const {
  evaluationRefundChecks, evaluationRequests, eventRegistrations, measurements, parentalConsents, parentAthleteLinks, reports, sessionAthleteSettings, sessionHistory, sprintFvProfiles, userGlobalAthleteLinks,
  userOrganizations, users, wellnessResponses,
} = schema;

/** Tells these accounts from the ones a coach adds, also after a merge moved their request to another athlete */
export const EVALUATION_ACCOUNT_PREFIX = "athlete_pending_eval_";

/** Made with the account, or derived from it */
const OWN_TABLES: PgTable[] = [evaluationRequests, parentalConsents, parentAthleteLinks, sessionAthleteSettings, sessionHistory, userGlobalAthleteLinks, userOrganizations];
/** Every other column with a foreign key to users, so such a new table protects the account without a change here. One without a foreign key goes in hasOtherData. */
const otherColumns = Object.values(schema as Record<string, unknown>)
  .filter((table): table is PgTable => is(table, PgTable) && !OWN_TABLES.includes(table))
  .flatMap((table) => getTableConfig(table).foreignKeys.map((key) => key.reference()))
  .filter((reference) => reference.foreignTable === users)
  .map((reference) => reference.columns[0]);

const neverConsented = (): SQL | undefined => and(
  sql`starts_with(${users.username}, ${EVALUATION_ACCOUNT_PREFIX})`,
  inArray(users.coppaStatus, ["pending_consent", "consent_revoked"]),
  notExists(db.select({ id: parentalConsents.id }).from(parentalConsents)
    .where(and(eq(parentalConsents.athleteUserId, users.id), sql`${parentalConsents.confirmedAt} IS NOT NULL`))),
  notExists(db.select({ id: evaluationRequests.id }).from(evaluationRequests)
    .where(and(eq(evaluationRequests.athleteId, users.id), inArray(evaluationRequests.status, ["awaiting_consent", "booked"])))),
);

async function hasOtherData(tx: Transaction, id: string): Promise<boolean> {
  const [{ found }] = await tx.execute<{ found: boolean }>(sql`SELECT ${or(
    sql`(SELECT count(*) FROM ${userOrganizations} WHERE ${userOrganizations.userId} = ${id}) > 1`,
    // These have no foreign key
    ...[measurements, eventRegistrations, sprintFvProfiles, wellnessResponses].map((table) => sql`EXISTS (SELECT 1 FROM ${table} WHERE ${table.userId} = ${id})`),
    sql`EXISTS (SELECT 1 FROM ${reports} WHERE ${reports.config}->>'athleteId' = ${id})`,
    ...otherColumns.map((column) => sql`EXISTS (SELECT 1 FROM ${column.table} WHERE ${column} = ${id})`),
  )} AS found`);
  return found;
}

/** Under the locks, so a parent who answers now is either seen here or finds the link gone. The consents first, like confirmConsent. */
async function mayDelete(tx: Transaction, id: string): Promise<boolean> {
  await tx.select({ id: parentalConsents.id }).from(parentalConsents).where(eq(parentalConsents.athleteUserId, id)).orderBy(parentalConsents.id).for("update");
  await tx.select({ id: users.id }).from(users).where(eq(users.id, id)).for("update");
  const [still] = await tx.select({ id: users.id }).from(users).where(and(eq(users.id, id), neverConsented()));
  return !!still && !(await hasOtherData(tx, id));
}

/** From the history of the account, because the request goes when its session is deleted. The address of the request paid, not a later one on the profile. */
async function keepForRefund(tx: Transaction, id: string): Promise<void> {
  const payment = sql<"paid" | "waived">`${sessionHistory.newValues}->>'payment'`;
  const rows = await tx.select({
    organizationId: sessionHistory.organizationId, markedAt: sessionHistory.createdAt, payment,
    contactEmail: sql<string>`COALESCE(${evaluationRequests.contactEmail}, lower(trim(${users.parentEmail})))`,
  })
    .from(sessionHistory)
    .innerJoin(users, eq(users.id, sessionHistory.athleteId))
    .leftJoin(evaluationRequests, sql`${evaluationRequests.id} = ${sessionHistory.newValues}->>'requestId'`)
    .where(and(eq(users.id, id), eq(payment, "paid"), or(isNotNull(evaluationRequests.contactEmail), isNotNull(users.parentEmail))));
  if (rows.length > 0) await tx.insert(evaluationRefundChecks).values(rows);
}

export async function deleteUnconsentedAccounts(): Promise<void> {
  for (const { id } of await db.select({ id: users.id }).from(users).where(neverConsented())) {
    try {
      if (await storage.deleteAthlete(id, async (tx) => {
        if (!(await mayDelete(tx, id))) return false;
        await keepForRefund(tx, id);
        return true;
      })) {
        await coppaService.writeCoppaAudit({ action: COPPA_ACTIONS.DATA_DELETION_COMPLETED, athleteUserId: id, details: { reason: "evaluation_without_consent" } });
      }
    } catch (error) {
      console.error("Evaluation account not deleted:", id, error instanceof Error ? error.name : "unknown error");
    }
  }
}
