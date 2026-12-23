/**
 * Pause, coach-set group, waiver marks and safety info of an athlete in one organization (AM-FEAT-038).
 *
 * The caller has already been authorized (routes/session-athlete-routes.ts). Pause, group and waiver changes write
 * session_history in the same transaction; it never holds a name, a copy location or an emergency contact.
 */

import { and, desc, eq, inArray, isNull, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "../db";
import { athleteSafetyInfo, auditLogs, parentAthleteLinks, sessionAthleteSettings, sessionHistory, sessionSettings, userOrganizations, users, waiverRecords } from "@shared/schema";
import {
  isAdultOn, isWaiverOnFile, sessionClearance, todayIn,
  type AgeFacts, type SafetyInfoInput, type SessionAthleteView, type SessionStatusInput, type WaiverMarkInput,
} from "@shared/session-athletes";
import { organizationsWithSessions } from "../middleware/require-sessions-enabled";
import { notFound } from "./session-changes";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** The request cannot be saved as it is; the message is for the user */
export class InvalidChangeError extends Error {}
/** The caller edited values that have changed since; nothing is written */
export class StaleSafetyInfoError extends Error {}
/** The same waiver is already on file */
export class DuplicateWaiverError extends Error {}
/** The athlete was deleted or left the organization, or Sessions was turned off */
export class AthleteGoneError extends Error {}
/** Parental consent was revoked or denied */
export class ConsentRevokedError extends Error {}

/** One row per role: a person can hold two in one organization until the role repair */
const athleteMembers = (executor: typeof db | Tx = db) => executor.select({
  id: users.id,
  organizationId: userOrganizations.organizationId,
  name: users.fullName,
  emails: users.emails,
  parentEmail: users.parentEmail,
  birthDate: users.birthDate,
  birthYear: users.birthYear,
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

export type SessionAthlete = Awaited<ReturnType<typeof athleteMembers>>[number];

const memberIs = (organizationId: string, athleteId: string): SQL =>
  and(isNull(users.deletedAt), eq(userOrganizations.organizationId, organizationId), eq(userOrganizations.userId, athleteId))!;

/** A member of this organization in any role, since coaches and admins train too; undefined when not (or no longer) one */
export async function getSessionAthlete(organizationId: string, athleteId: string): Promise<SessionAthlete | undefined> {
  const [athlete] = await athleteMembers().where(memberIs(organizationId, athleteId));
  return athlete;
}

/** These people as members of the organizations with Sessions on, one entry per person and organization, by name */
export async function listSessionMemberships(athleteIds: string[]): Promise<SessionAthlete[]> {
  const rows = await athleteMembers()
    .where(and(isNull(users.deletedAt), inArray(userOrganizations.userId, athleteIds), inArray(userOrganizations.organizationId, organizationsWithSessions())))
    .orderBy(users.fullName, users.id);
  return [...new Map(rows.map((r) => [`${r.id} ${r.organizationId}`, r])).values()];
}

/**
 * First step of every write: reads the athlete again and keeps them from being deleted, merged or removed from the
 * organization until the write commits. Those paths change the user or membership row, so one side waits for the other.
 */
export async function lockAthlete(tx: Tx, { organizationId, id }: Pick<SessionAthlete, "organizationId" | "id">): Promise<SessionAthlete> {
  const [athlete] = await athleteMembers(tx).where(memberIs(organizationId, id)).for("share", { of: [users, userOrganizations] });
  if (!athlete) throw new AthleteGoneError();
  return athlete;
}

const settingsRowOf = (athlete: SessionAthlete) =>
  and(eq(sessionAthleteSettings.organizationId, athlete.organizationId), eq(sessionAthleteSettings.athleteId, athlete.id));

/** Locks the athlete's settings row, created when missing: writes about one athlete in one organization take turns */
async function lockSettingsRow(tx: Tx, athlete: SessionAthlete) {
  await tx.insert(sessionAthleteSettings).values({ organizationId: athlete.organizationId, athleteId: athlete.id }).onConflictDoNothing();
  const [row] = await tx.select().from(sessionAthleteSettings).where(settingsRowOf(athlete)).for("update");
  return row;
}

export async function listClearance(organizationId: string) {
  const members = await athleteMembers().where(and(isNull(users.deletedAt), eq(userOrganizations.organizationId, organizationId))).orderBy(users.fullName, users.id);
  return [...new Map(members.map((m) => [m.id, m])).values()].map((athlete) => ({ athleteId: athlete.id, name: athlete.name, status: sessionClearance(athlete) }));
}

/** No row when Sessions is off, which can happen after the route checked it */
export const settingsOf = (executor: typeof db | Tx, organizationId: string) => executor.select().from(sessionSettings)
  .where(and(eq(sessionSettings.organizationId, organizationId), eq(sessionSettings.sessionsEnabled, true)));

/** The ids of these athletes who have the organization's waiver on file (O3) */
export async function waiversOnFile(executor: typeof db | Tx, organizationId: string, athletes: Array<AgeFacts & { id: string }>): Promise<Set<string>> {
  const [settings] = await settingsOf(executor, organizationId);
  if (!settings) throw notFound();
  const records = await executor.select().from(waiverRecords)
    .where(and(eq(waiverRecords.organizationId, organizationId), inArray(waiverRecords.athleteId, athletes.map((a) => a.id))));
  return new Set(athletes
    .filter((a) => isWaiverOnFile(records.filter((r) => r.athleteId === a.id), settings.waiverOldestAcceptedVersion, a))
    .map((a) => a.id));
}

/** R3: linked parents with an account, to call from the field */
async function getParents(athleteId: string) {
  const parents = await db.select({ name: users.fullName, phones: users.phoneNumbers })
    .from(parentAthleteLinks).innerJoin(users, eq(users.id, parentAthleteLinks.parentUserId))
    .where(and(eq(parentAthleteLinks.athleteUserId, athleteId), eq(parentAthleteLinks.isActive, true), isNull(users.deletedAt)))
    .orderBy(users.fullName, users.id);
  return parents.map((p) => ({ name: p.name, phones: p.phones ?? [] }));
}

/** staff: a coach or admin who is a member of the organization, not only a site admin (R3). Undefined when Sessions is off. */
export async function getCoachView(athlete: SessionAthlete, staff: boolean, canEdit: boolean): Promise<NonNullable<SessionAthleteView["coach"]> | undefined> {
  const [settings] = await settingsOf(db, athlete.organizationId);
  if (!settings) return undefined;
  const marker = alias(users, "marker");
  const voider = alias(users, "voider");
  const records = await db.select({
    id: waiverRecords.id,
    signerName: waiverRecords.signerName,
    signedOn: waiverRecords.signedOn,
    waiverVersion: waiverRecords.waiverVersion,
    copyLocation: waiverRecords.copyLocation,
    signedByGuardian: waiverRecords.signedByGuardian,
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
    parents: staff ? await getParents(athlete.id) : null,
    coachSetGroup: athlete.coachSetGroup,
    canEdit,
    waiver: {
      required: settings.waiverRequired,
      currentVersion: settings.waiverCurrentVersion,
      oldestAcceptedVersion: settings.waiverOldestAcceptedVersion,
      onFile: isWaiverOnFile(records, settings.waiverOldestAcceptedVersion, athlete),
      records: records.map((r) => ({ ...r, createdAt: r.createdAt.toISOString(), voidedAt: r.voidedAt?.toISOString() ?? null })),
    },
  };
}

const coachHistory = (tx: Tx, athlete: SessionAthlete, actorId: string, row: {
  entityType: "athlete_settings" | "waiver"; entityId: string; action: string; earlierValues?: object; newValues: object;
}) => tx.insert(sessionHistory).values({ ...row, organizationId: athlete.organizationId, athleteId: athlete.id, actorType: "coach", actorId });

/** Pausing keeps every booking (C5). A change to what is already stored writes nothing. */
export async function updateSessionStatus(member: SessionAthlete, input: SessionStatusInput, actorId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const athlete = await lockAthlete(tx, member);
    if (input.coachSetGroup !== undefined && athlete.birthDate) {
      throw new InvalidChangeError("The age group comes from the athlete's date of birth");
    }
    const own = settingsRowOf(athlete);
    const before = await lockSettingsRow(tx, athlete);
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

export async function markWaiver(member: SessionAthlete, input: WaiverMarkInput, actorId: string): Promise<string> {
  return db.transaction(async (tx) => {
    const athlete = await lockAthlete(tx, member);
    // Locked, so the accepted versions cannot change before this commits
    const [settings] = await settingsOf(tx, athlete.organizationId).for("share");
    if (!settings) throw new AthleteGoneError();
    if (input.waiverVersion < settings.waiverOldestAcceptedVersion || input.waiverVersion > settings.waiverCurrentVersion) {
      throw new InvalidChangeError("That waiver version is not accepted");
    }
    // Sessions cannot be on without a time zone (session_settings_enabled_needs_time_zone)
    if (input.signedOn > todayIn(settings.timeZone!)) throw new InvalidChangeError("The date signed cannot be in the future");
    if (athlete.birthDate && input.signedOn < athlete.birthDate) throw new InvalidChangeError("The date signed is before the athlete's date of birth");
    if (isAdultOn(athlete, input.signedOn) === input.signedByGuardian) {
      throw new InvalidChangeError(input.signedByGuardian
        ? "The athlete was an adult on the date signed, so the athlete signs"
        : "The athlete was a minor on the date signed, so a parent or guardian must sign");
    }
    await lockSettingsRow(tx, athlete); // a double tap or two coaches at once: the second sees the first one's record
    const [duplicate] = await tx.select({ id: waiverRecords.id }).from(waiverRecords).where(and(
      eq(waiverRecords.organizationId, athlete.organizationId),
      eq(waiverRecords.athleteId, athlete.id),
      eq(waiverRecords.signerName, input.signerName),
      eq(waiverRecords.signedOn, input.signedOn),
      eq(waiverRecords.waiverVersion, input.waiverVersion),
      eq(waiverRecords.copyLocation, input.copyLocation),
      eq(waiverRecords.signedByGuardian, input.signedByGuardian),
      isNull(waiverRecords.voidedAt),
    )).limit(1);
    if (duplicate) throw new DuplicateWaiverError();
    const [{ id }] = await tx.insert(waiverRecords)
      .values({ ...input, organizationId: athlete.organizationId, athleteId: athlete.id, markedBy: actorId })
      .returning({ id: waiverRecords.id });
    await coachHistory(tx, athlete, actorId, {
      entityType: "waiver", entityId: id, action: "marked",
      newValues: { waiverVersion: input.waiverVersion, signedOn: input.signedOn, signedBy: input.signedByGuardian ? "guardian" : "athlete" },
    });
    return id;
  });
}

/** False when this athlete has no such record in this organization, or it was already voided */
export async function voidWaiver(member: SessionAthlete, waiverId: string, actorId: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const athlete = await lockAthlete(tx, member);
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
    updatedAt: row?.updatedAt.toISOString() ?? null,
  };
}

/** Nothing new is collected about a child whose parent revoked or denied consent */
export const isConsentRevoked = (athlete: SessionAthlete): boolean => athlete.coppaStatus === "consent_revoked";

/** expectedUpdatedAt is what the caller loaded, so a parent and a coach never silently replace each other's changes */
export async function saveSafetyInfo(member: SessionAthlete, input: SafetyInfoInput, expectedUpdatedAt: string | null, actorId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const athlete = await lockAthlete(tx, member);
    if (isConsentRevoked(athlete)) throw new ConsentRevokedError();
    const now = new Date();
    if (expectedUpdatedAt === null) {
      const inserted = await tx.insert(athleteSafetyInfo)
        .values({ ...input, organizationId: athlete.organizationId, athleteId: athlete.id, updatedBy: actorId, updatedAt: now })
        .onConflictDoNothing().returning({ id: athleteSafetyInfo.id });
      if (inserted.length === 0) throw new StaleSafetyInfoError();
    } else {
      const [before] = await tx.select().from(athleteSafetyInfo).where(safetyInfoOf(athlete)).for("update");
      const expected = new Date(expectedUpdatedAt).getTime();
      if (before?.updatedAt.getTime() !== expected) throw new StaleSafetyInfoError();
      if ((Object.keys(input) as Array<keyof SafetyInfoInput>).every((key) => input[key] === before[key])) return;
      // Always later than the previous save, also within one millisecond
      const updatedAt = new Date(Math.max(now.getTime(), expected + 1));
      await tx.update(athleteSafetyInfo).set({ ...input, updatedBy: actorId, updatedAt }).where(safetyInfoOf(athlete));
    }
    // Who and when, never what. "user_updated" is in the audit_logs CHECK, which db:push databases lack.
    await tx.insert(auditLogs).values({
      userId: actorId, action: "user_updated", resourceType: "user", resourceId: athlete.id,
      details: JSON.stringify({ section: "safety_info", organizationId: athlete.organizationId }),
    });
  });
}
