/**
 * What every change to a training session or booking shares (AM-FEAT-038): the session lock, the history entry, the
 * error of a refused change, and the preview a coach confirms.
 *
 * Lock order: training_sessions row, then the athlete (users, user_organizations), then session_bookings rows. A
 * transaction that changes several sessions locks them in the order of their ids.
 */

import crypto from "crypto";
import { eq, sql } from "drizzle-orm";
import { db } from "../db";
import { sessionBookings, sessionHistory, trainingSessions } from "@shared/schema";
import type { BookingReply } from "@shared/session-bookings";

export type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type SessionRow = typeof trainingSessions.$inferSelect;

/** A rule refused the change; nothing was written. details goes into the answer. */
export class SessionRuleError extends Error {
  constructor(readonly status: 400 | 404 | 409, message: string, readonly code?: string, readonly details?: object) {
    super(message);
  }
}
export const notFound = () => new SessionRuleError(404, "Not found");
export const dateText = (date: string) => new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" }).format(new Date(date));
export const sessionCancelled = () => new SessionRuleError(409, "This session is cancelled.");

type HistoryEntry = Omit<typeof sessionHistory.$inferInsert, "actorType"> & Partial<Pick<typeof sessionHistory.$inferInsert, "actorType">>;

/** By a coach unless the entry says otherwise */
export async function record(tx: Transaction, entry: HistoryEntry | HistoryEntry[]) {
  const entries = [entry].flat();
  if (entries.length > 0) await tx.insert(sessionHistory).values(entries.map((e) => ({ actorType: "coach" as const, ...e })));
}

/** currentReply (packages/shared/session-bookings.ts) for a query that joins both tables */
export const currentReplySql = sql<BookingReply | null>`CASE WHEN ${sessionBookings.replyStartsAt} = ${trainingSessions.startsAt} THEN ${sessionBookings.reply} END`;

/** The coach approved it, and its time to pay or to get consent is not over */
export const holdsPlace = (request: "r" | "evaluation_requests") => sql`${sql.raw(request)}.hold_until > ${new Date().toISOString()}::timestamptz`;

/**
 * The bookings and the approved evaluation requests take every place. For a query on training_sessions. Read it under
 * lockSession before a write that takes a place.
 */
export const isFull = () => sql<boolean>`(
  (SELECT count(*) FROM session_bookings b WHERE b.session_id = training_sessions.id AND b.status = 'active')
  + (SELECT count(*) FROM evaluation_requests r WHERE r.session_id = training_sessions.id AND ${holdsPlace("r")})) >= training_sessions.spots`;

export const isSessionFull = async (tx: Transaction | typeof db, id: string) =>
  (await tx.select({ full: isFull() }).from(trainingSessions).where(eq(trainingSessions.id, id)))[0]?.full ?? true;

/**
 * Every change to a session or its bookings starts here, so they take turns. Not FOR UPDATE: that also blocks the
 * foreign key check of a history row, and someone who leaves the organization writes one while holding the membership
 * a booking in progress waits for (a deadlock).
 */
export async function lockSession(tx: Transaction, id: string): Promise<SessionRow> {
  const [row] = await tx.select().from(trainingSessions).where(eq(trainingSessions.id, id)).for("no key update");
  if (!row) throw notFound();
  return row;
}

// A change the coach sees before it is saved

export const planIdOf = (content: unknown) => crypto.createHash("sha256").update(JSON.stringify(content)).digest("hex");
export const planChanged = (plan: object) => new SessionRuleError(409, "Something changed since you saw this list. Nothing was saved. Check the new list.", "plan_changed", { plan });

class NotConfirmed extends Error {}

/** Runs the change and says what it did. It is kept only with the planId of that same answer; without one this is the preview. */
export async function confirmed<T extends object>(planId: string | undefined, input: unknown, change: (tx: Transaction) => Promise<T>): Promise<T & { planId: string }> {
  let plan!: T & { planId: string };
  try {
    await db.transaction(async (tx) => {
      const result = await change(tx);
      plan = { planId: planIdOf([input, result]), ...result };
      if (plan.planId !== planId) throw new NotConfirmed();
    });
  } catch (error) {
    if (!(error instanceof NotConfirmed)) throw error;
    if (planId) throw planChanged(plan);
  }
  return plan;
}
