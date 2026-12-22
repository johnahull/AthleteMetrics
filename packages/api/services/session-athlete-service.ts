/**
 * Pause, coach-set group, waiver marks and safety info of an athlete in one organization (AM-FEAT-038).
 *
 * The caller has already been authorized (routes/session-athlete-routes.ts). Pause, group and waiver changes write
 * session_history in the same transaction; it never holds a name, a copy location, an emergency contact or medical notes.
 */

import { and, desc, eq, isNull } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "../db";
import { athleteSafetyInfo, sessionAthleteSettings, sessionHistory, sessionSettings, userOrganizations, users, waiverRecords } from "@shared/schema";
import {
  isAdultOn, isWaiverOnFile, sessionClearance, todayIn,
  type SafetyInfoInput, type SessionAthleteView, type SessionStatusInput, type WaiverMarkInput,
} from "@shared/session-athletes";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** The request cannot be saved as it is; the message is for the user */
export class InvalidChangeError extends Error {}
/** The caller edited values that have changed since; nothing is written */
export class StaleSafetyInfoError extends Error {}

const athleteMembers = () => db.select({
  id: users.id,
  organizationId: userOrganizations.organizationId,
  birthDate: users.birthDate,
  coppaStatus: users.coppaStatus,
  pausedAt: sessionAthleteSettings.pausedAt,
  coachSetGroup: sessionAthleteSettings.coachSetGroup,
})
  .from(userOrganizations)
  .innerJoin(users, eq(users.id, userOrganizations.userId))
  .leftJoin(sessionAthleteSettings, and(
    eq(sessionAthleteSettings.organizationId, userOrganizations.organizationId),
    eq(sessionAthleteSettings.athleteId, userOrganizations.userId),
  ))
  .$dynamic();

const isAthlete = and(eq(userOrganizations.role, "athlete"), isNull(users.deletedAt));

export type SessionAthlete = Awaited<ReturnType<typeof athleteMembers>>[number];

/** The athlete as a member of this organization; undefined when they are not (or no longer) one of its athletes */
export async function getSessionAthlete(organizationId: string, athleteId: string): Promise<SessionAthlete | undefined> {
  const [athlete] = await athleteMembers()
    .where(and(isAthlete, eq(userOrganizations.organizationId, organizationId), eq(userOrganizations.userId, athleteId)));
  return athlete;
}

export async function listClearance(organizationId: string) {
  const athletes = await athleteMembers().where(and(isAthlete, eq(userOrganizations.organizationId, organizationId)));
  return athletes.map((athlete) => ({ athleteId: athlete.id, status: sessionClearance(athlete) }));
}

async function settingsOf(organizationId: string) {
  const [settings] = await db.select().from(sessionSettings).where(eq(sessionSettings.organizationId, organizationId));
  return settings;
}

export async function getCoachView(athlete: SessionAthlete): Promise<NonNullable<SessionAthleteView["coach"]>> {
  const settings = await settingsOf(athlete.organizationId);
  const marker = alias(users, "marker");
  const voider = alias(users, "voider");
  const records = await db.select({
    id: waiverRecords.id,
    signerName: waiverRecords.signerName,
    signedOn: waiverRecords.signedOn,
    waiverVersion: waiverRecords.waiverVersion,
    copyLocation: waiverRecords.copyLocation,
    markedByName: marker.fullName,
    createdAt: waiverRecords.createdAt,
    voidedAt: waiverRecords.voidedAt,
    voidedByName: voider.fullName,
  })
    .from(waiverRecords)
    .leftJoin(marker, eq(marker.id, waiverRecords.markedBy))
    .leftJoin(voider, eq(voider.id, waiverRecords.voidedBy))
    .where(and(eq(waiverRecords.organizationId, athlete.organizationId), eq(waiverRecords.athleteId, athlete.id)))
    .orderBy(desc(waiverRecords.createdAt));
  return {
    status: sessionClearance(athlete),
    pausedAt: athlete.pausedAt?.toISOString() ?? null,
    birthDate: athlete.birthDate,
    coachSetGroup: athlete.coachSetGroup,
    waiver: {
      required: settings.waiverRequired,
      currentVersion: settings.waiverCurrentVersion,
      oldestAcceptedVersion: settings.waiverOldestAcceptedVersion,
      onFile: isWaiverOnFile(records, settings.waiverOldestAcceptedVersion),
      records: records.map((r) => ({ ...r, createdAt: r.createdAt.toISOString(), voidedAt: r.voidedAt?.toISOString() ?? null })),
    },
  };
}

const coachHistory = (tx: Tx, athlete: SessionAthlete, actorId: string, row: {
  entityType: "athlete_settings" | "waiver"; entityId: string; action: string; earlierValues?: object; newValues: object;
}) => tx.insert(sessionHistory).values({ ...row, organizationId: athlete.organizationId, athleteId: athlete.id, actorType: "coach", actorId });

/** Pausing keeps every booking (C5). A change to what is already stored writes nothing. */
export async function updateSessionStatus(athlete: SessionAthlete, input: SessionStatusInput, actorId: string): Promise<void> {
  if (input.coachSetGroup !== undefined && athlete.birthDate) {
    throw new InvalidChangeError("The age group comes from the athlete's date of birth");
  }
  const { organizationId, id: athleteId } = athlete;
  const own = and(eq(sessionAthleteSettings.organizationId, organizationId), eq(sessionAthleteSettings.athleteId, athleteId));
  await db.transaction(async (tx) => {
    await tx.insert(sessionAthleteSettings).values({ organizationId, athleteId }).onConflictDoNothing();
    const [before] = await tx.select().from(sessionAthleteSettings).where(own).for("update");
    const now = new Date();
    if (input.paused !== undefined && input.paused !== !!before.pausedAt) {
      const next = input.paused ? { pausedAt: now, pausedBy: actorId } : { pausedAt: null, pausedBy: null };
      await tx.update(sessionAthleteSettings).set({ ...next, updatedAt: now }).where(own);
      await coachHistory(tx, athlete, actorId, {
        entityType: "athlete_settings", entityId: before.id, action: input.paused ? "paused" : "resumed",
        earlierValues: { pausedAt: before.pausedAt, pausedBy: before.pausedBy }, newValues: next,
      });
    }
    if (input.coachSetGroup !== undefined && input.coachSetGroup !== before.coachSetGroup) {
      await tx.update(sessionAthleteSettings).set({ coachSetGroup: input.coachSetGroup, updatedAt: now }).where(own);
      await coachHistory(tx, athlete, actorId, {
        entityType: "athlete_settings", entityId: before.id, action: "group_set",
        earlierValues: { coachSetGroup: before.coachSetGroup }, newValues: { coachSetGroup: input.coachSetGroup },
      });
    }
  });
}

export async function markWaiver(athlete: SessionAthlete, input: WaiverMarkInput, actorId: string): Promise<string> {
  const settings = await settingsOf(athlete.organizationId);
  if (input.waiverVersion < settings.waiverOldestAcceptedVersion || input.waiverVersion > settings.waiverCurrentVersion) {
    throw new InvalidChangeError("That waiver version is not accepted");
  }
  // Sessions cannot be on without a time zone (session_settings_enabled_needs_time_zone)
  if (input.signedOn > todayIn(settings.timeZone!)) throw new InvalidChangeError("The date signed cannot be in the future");
  const { signedByGuardian, ...record } = input;
  if (isAdultOn(athlete, input.signedOn) === signedByGuardian) {
    throw new InvalidChangeError(signedByGuardian
      ? "The athlete was an adult on the date signed, so the athlete signs"
      : "The athlete was a minor on the date signed, so a parent or guardian must sign");
  }
  return db.transaction(async (tx) => {
    const [{ id }] = await tx.insert(waiverRecords)
      .values({ ...record, organizationId: athlete.organizationId, athleteId: athlete.id, markedBy: actorId })
      .returning({ id: waiverRecords.id });
    await coachHistory(tx, athlete, actorId, {
      entityType: "waiver", entityId: id, action: "marked",
      newValues: { waiverVersion: input.waiverVersion, signedOn: input.signedOn, signedBy: signedByGuardian ? "guardian" : "athlete" },
    });
    return id;
  });
}

/** False when this athlete has no such record in this organization, or it was already voided */
export async function voidWaiver(athlete: SessionAthlete, waiverId: string, actorId: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const now = new Date();
    const [voided] = await tx.update(waiverRecords).set({ voidedAt: now, voidedBy: actorId })
      .where(and(
        eq(waiverRecords.id, waiverId),
        eq(waiverRecords.organizationId, athlete.organizationId),
        eq(waiverRecords.athleteId, athlete.id),
        isNull(waiverRecords.voidedAt),
      ))
      .returning({ id: waiverRecords.id });
    if (!voided) return false;
    await coachHistory(tx, athlete, actorId, {
      entityType: "waiver", entityId: waiverId, action: "voided", earlierValues: { voidedAt: null }, newValues: { voidedAt: now },
    });
    return true;
  });
}

const safetyInfoOf = (athlete: SessionAthlete) =>
  and(eq(athleteSafetyInfo.organizationId, athlete.organizationId), eq(athleteSafetyInfo.athleteId, athlete.id));

export async function getSafetyInfo(athlete: SessionAthlete): Promise<SafetyInfoInput & { updatedAt: string | null }> {
  const [row] = await db.select().from(athleteSafetyInfo).where(safetyInfoOf(athlete));
  return {
    emergencyContactName: row?.emergencyContactName ?? null,
    emergencyContactPhone: row?.emergencyContactPhone ?? null,
    medicalNotes: row?.medicalNotes ?? null,
    updatedAt: row?.updatedAt.toISOString() ?? null,
  };
}

/** expectedUpdatedAt is what the caller loaded, so a parent and a coach never silently replace each other's notes */
export async function saveSafetyInfo(athlete: SessionAthlete, input: SafetyInfoInput, expectedUpdatedAt: string | null, actorId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const now = new Date();
    if (expectedUpdatedAt === null) {
      const inserted = await tx.insert(athleteSafetyInfo)
        .values({ ...input, organizationId: athlete.organizationId, athleteId: athlete.id, updatedBy: actorId, updatedAt: now })
        .onConflictDoNothing().returning({ id: athleteSafetyInfo.id });
      if (inserted.length === 0) throw new StaleSafetyInfoError();
      return;
    }
    const [before] = await tx.select({ updatedAt: athleteSafetyInfo.updatedAt }).from(athleteSafetyInfo).where(safetyInfoOf(athlete)).for("update");
    const expected = new Date(expectedUpdatedAt).getTime();
    if (before?.updatedAt.getTime() !== expected) throw new StaleSafetyInfoError();
    // Always later than the previous save, also within one millisecond
    const updatedAt = new Date(Math.max(now.getTime(), expected + 1));
    await tx.update(athleteSafetyInfo).set({ ...input, updatedBy: actorId, updatedAt }).where(safetyInfoOf(athlete));
  });
}
