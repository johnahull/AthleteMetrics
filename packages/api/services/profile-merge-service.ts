/**
 * Profile Merge Service
 *
 * Enables org admins to merge duplicate athlete profiles within their organization.
 * This addresses the scenario where a coach creates an athlete profile (Profile A)
 * and the same person later signs up with a different email (Profile B).
 *
 * Key design decisions:
 * - One READ COMMITTED transaction that locks both users and their memberships first and then checks everything again. Not
 *   SERIALIZABLE: its snapshot is taken before the lock is granted, so it misses what a writer it waited for committed
 * - The data of EVERY organization moves, so an org admin must be org admin of all of them; otherwise, and when either
 *   profile holds a staff role anywhere, only a site admin may merge
 * - The target takes over the child status it lacks (minor, birth date, parent, consent); a merge that would hide an
 *   unresolved consent or a child's age is blocked (athlete-identity-merge.ts)
 * - Historical references (submittedBy, verifiedBy, createdBy) are NOT modified
 * - Source user is soft-deleted after merge (preserving audit trail)
 * - Linking a join request to an existing athlete (linkProfiles) moves the same data under the same rules
 * - Sessions are invalidated to force re-authentication
 * - Comprehensive audit logging for compliance
 */

import { recalculateMeasurementAges } from '../lib/measurement-age';
import { BaseService } from "./base-service";
import { db } from "../db";
import { eq, and, sql, inArray, isNull, isNotNull, desc } from "drizzle-orm";
import { mergeTeamMemberships } from "../lib/team-membership";
import { z } from "zod";
import {
  users,
  measurements,
  userOrganizations,
  userTeams,
  goals,
  userAchievements,
  wellnessResponses,
  wellnessRequests,
  wellnessSchedules,
  eventRegistrations,
  eventInvitations,
  reportShares,
  reports,
  athleteProfiles,
  athleteNotes,
  athleteFormReviews,
  userGlobalAthleteLinks,
  pushSubscriptions,
  notificationPreferences,
  parentalConsents,
  parentAthleteLinks,
  membershipRequests,
  accountLinkingTokens,
  auditLogs,
} from "@shared/schema";
import type { User } from "@shared/schema";
import { EVAL_REPORT_TYPE } from "@shared/eval-report-config";
import { activeGlobalAthleteLink } from "./global-athlete-service";
import { deleteObjects, formReviewImageColumns, formReviewImageKeys } from "./media-storage";
import { mergeAthleteSessionData } from "./athlete-session-data";
import { childStatusConflicts, childStatusFrom, lockConsents, mergeAthleteIdentityData, rowsToMove } from "./athlete-identity-merge";
import type { Transaction } from "./session-changes";
import { lockUsersAndMemberships } from "./session-booking-service";
import { deleteUserSessions } from "../lib/session-helpers";
import { verifiedAfterEmailChange } from "./verified-address";
import { newestConsentRefusesAi, restrictPublicLinks } from "./coppa-service";

/**
 * Result of a merge preview operation
 */
export interface MergePreview {
  source: {
    id: string;
    fullName: string;
    emails: string[];
    measurementCount: number;
    teamMembershipCount: number;
    goalCount: number;
    achievementCount: number;
    wellnessResponseCount: number;
    eventRegistrationCount: number;
    hasGlobalAthleteLink: boolean;
    globalAthleteId?: string;
    oauthProviders: string[];
  };
  target: {
    id: string;
    fullName: string;
    emails: string[];
    measurementCount: number;
    teamMembershipCount: number;
    goalCount: number;
    achievementCount: number;
    wellnessResponseCount: number;
    eventRegistrationCount: number;
    hasGlobalAthleteLink: boolean;
    globalAthleteId?: string;
    oauthProviders: string[];
  };
  /** What else moves, in every organization, for the kinds either profile has */
  otherData: { label: string; source: number; target: number }[];
  conflicts: MergeConflict[];
  warnings: string[];
  canMerge: boolean;
  blockingReason?: string;
}

/**
 * Represents a conflict that may occur during merge
 */
export interface MergeConflict {
  type: "measurement_same_date" | "team_membership_overlap" | "oauth_same_provider" | "global_athlete_different" | "child_status" | "parent_account";
  description: string;
  sourceData?: any;
  targetData?: any;
  resolution?: "keep_both" | "keep_target" | "keep_source" | "blocked";
}

/**
 * Result of a completed merge operation
 */
export interface MergeResult {
  success: boolean;
  mergeId: string;
  summary: {
    measurementsTransferred: number;
    teamMembershipsTransferred: number;
    goalsTransferred: number;
    achievementsTransferred: number;
    wellnessResponsesTransferred: number;
    eventRegistrationsTransferred: number;
    /** Eval reports re-pointed to the target. Always set by a live merge; the dry-run preview does not count them, so it is omitted there. */
    evalReportsTransferred?: number;
    individualReportsTransferred?: number;
    athleteNotesTransferred?: number;
    formReviewsTransferred?: number;
    sessionBookingsTransferred?: number;
    sprintProfilesTransferred?: number;
    parentLinksTransferred?: number;
    parentalConsentsTransferred?: number;
    waiverSubmissionsTransferred?: number;
    emailsMerged: number;
    sessionsInvalidated: number;
  };
  auditLogId: string;
  targetUserId: string;
  sourceUserSoftDeleted: boolean;
}

/**
 * Options for the merge operation
 */
export interface MergeOptions {
  dryRun?: boolean;
  conflictResolution?: {
    measurementConflicts?: "keep_both" | "keep_target" | "keep_source";
    teamMembershipConflicts?: "merge_dates" | "keep_target";
  };
}

/**
 * Request context for audit logging
 */
interface RequestContext {
  ipAddress?: string;
  userAgent?: string;
}

export class ProfileMergeService extends BaseService {
  /**
   * Preview what would happen if two profiles were merged
   * This is a read-only operation that shows the admin what data would be transferred
   */
  async previewMerge(
    orgId: string,
    sourceUserId: string,
    targetUserId: string,
    actorId: string
  ): Promise<MergePreview> {
    // Validate the actor has org admin access
    await this.validateMergeAuthorization(orgId, actorId);

    // Prevent merging a user with themselves
    if (sourceUserId === targetUserId) {
      throw new Error("Cannot merge a user with themselves");
    }

    // Validate both users exist and are in the organization
    const [sourceUser, targetUser] = await Promise.all([
      this.storage.getUser(sourceUserId),
      this.storage.getUser(targetUserId),
    ]);

    if (!sourceUser || sourceUser.deletedAt) {
      throw new Error("Source user not found or has been deleted");
    }
    if (!targetUser || targetUser.deletedAt) {
      throw new Error("Target user not found or has been deleted");
    }

    // Verify both are athletes in the organization
    await this.validateUsersAreOrgAthletes(orgId, sourceUserId, targetUserId);
    const [sourceRows, targetRows] = await Promise.all([rowsToMove(db, sourceUserId), rowsToMove(db, targetUserId)]);
    await this.validateMergeAuthority(actorId, [sourceUser, targetUser], sourceRows.organizationIds);

    // Gather data counts for both profiles
    const [sourceData, targetData] = await Promise.all([
      this.gatherProfileData(sourceUserId),
      this.gatherProfileData(targetUserId),
    ]);
    const otherData = [...sourceRows.counts]
      .map(([label, source]) => ({ label, source, target: targetRows.counts.get(label) ?? 0 }))
      .filter(({ source, target }) => source + target > 0);

    // Detect conflicts
    const conflicts = await this.detectConflicts(sourceUserId, targetUserId, sourceUser, targetUser);

    // Determine if merge can proceed
    const blockingConflicts = conflicts.filter(c => c.resolution === "blocked");
    const canMerge = blockingConflicts.length === 0;
    const blockingReason = blockingConflicts.length > 0
      ? blockingConflicts.map(c => c.description).join("; ")
      : undefined;

    // Generate warnings (non-blocking issues)
    const warnings: string[] = [];
    if (sourceData.measurementCount > 0) {
      warnings.push(`${sourceData.measurementCount} measurements will be transferred to ${targetUser.fullName}`);
    }
    if (sourceData.hasGlobalAthleteLink && targetData.hasGlobalAthleteLink &&
        sourceData.globalAthleteId === targetData.globalAthleteId) {
      warnings.push("Both profiles are linked to the same Global Athlete - link will be consolidated");
    }

    if (Object.keys(childStatusFrom(sourceUser, targetUser)).length > 0) {
      warnings.push(`${targetUser.fullName} takes over the missing birth date, parent email or parental consent of the source profile`);
    }

    // Check for indicators that these might be different people
    const differentPeopleWarnings = this.detectDifferentPeopleIndicators(sourceUser, targetUser);
    warnings.push(...differentPeopleWarnings);

    return {
      source: {
        id: sourceUserId,
        fullName: sourceUser.fullName,
        emails: sourceUser.emails || [],
        ...sourceData,
        oauthProviders: this.getOAuthProviders(sourceUser),
      },
      target: {
        id: targetUserId,
        fullName: targetUser.fullName,
        emails: targetUser.emails || [],
        ...targetData,
        oauthProviders: this.getOAuthProviders(targetUser),
      },
      otherData,
      conflicts,
      warnings,
      canMerge,
      blockingReason,
    };
  }

  /**
   * Execute the profile merge operation
   * Transfers all data from source to target, then soft-deletes source
   */
  async mergeProfiles(
    orgId: string,
    sourceUserId: string,
    targetUserId: string,
    actorId: string,
    options: MergeOptions = {},
    context?: RequestContext
  ): Promise<MergeResult> {
    const mergeId = crypto.randomUUID();

    // Validate authorization
    await this.validateMergeAuthorization(orgId, actorId);

    // Validate users
    const [sourceUser, targetUser] = await Promise.all([
      this.storage.getUser(sourceUserId),
      this.storage.getUser(targetUserId),
    ]);

    if (!sourceUser || sourceUser.deletedAt) {
      throw new Error("Source user not found or has been deleted");
    }
    if (!targetUser || targetUser.deletedAt) {
      throw new Error("Target user not found or has been deleted");
    }

    // Cannot merge same user
    if (sourceUserId === targetUserId) {
      throw new Error("Cannot merge a user with themselves");
    }

    await this.validateMergeable(orgId, sourceUser, targetUser, actorId);

    // If dry run, return preview data
    if (options.dryRun) {
      const sourceData = await this.gatherProfileData(sourceUserId);
      return {
        success: true,
        mergeId,
        summary: {
          measurementsTransferred: sourceData.measurementCount,
          teamMembershipsTransferred: sourceData.teamMembershipCount,
          goalsTransferred: sourceData.goalCount,
          achievementsTransferred: sourceData.achievementCount,
          wellnessResponsesTransferred: sourceData.wellnessResponseCount,
          eventRegistrationsTransferred: sourceData.eventRegistrationCount,
          emailsMerged: (sourceUser.emails || []).length,
          sessionsInvalidated: 0,
        },
        auditLogId: "dry-run",
        targetUserId,
        sourceUserSoftDeleted: false,
      };
    }

    let formReviewImageKeysToDelete: string[] = []; // kinograms of dropped (clashing) form reviews, deleted after the commit
    const result = await db.transaction(async (tx) => {
      const locked = await this.lockProfiles(tx, [sourceUserId, targetUserId]);
      const sourceUser = locked.find(u => u.id === sourceUserId);
      const targetUser = locked.find(u => u.id === targetUserId);

      if (!sourceUser || sourceUser.deletedAt) {
        throw new Error("Source user has already been deleted. Another merge may have completed.");
      }
      if (!targetUser || targetUser.deletedAt) {
        throw new Error("Target user has already been deleted. Another merge may have completed.");
      }

      // TOCTOU fix: Re-validate authorization inside transaction
      // This prevents race conditions where actor permissions change between initial check and merge execution
      await this.validateMergeAuthorization(orgId, actorId);
      await this.validateMergeable(orgId, sourceUser, targetUser, actorId, tx);

      // Merge user emails (add source emails to target if not duplicate)
      const sourceEmails = sourceUser.emails || [];
      const targetEmails = new Set((targetUser.emails || []).map(e => e.toLowerCase()));
      const newEmails: string[] = [];

      // Use Zod for robust email validation (consistent with codebase patterns)
      const emailSchema = z.string().email();

      for (const email of sourceEmails) {
        // Validate email format before merging
        const validationResult = emailSchema.safeParse(email);
        if (!validationResult.success) {
          console.warn(`[Profile Merge] Skipping invalid email during merge: ${email}`);
          continue;
        }

        if (!targetEmails.has(email.toLowerCase())) {
          newEmails.push(email);
        }
      }
      if (newEmails.length > 0) {
        const mergedEmails = [...(targetUser.emails || []), ...newEmails];
        await tx.update(users)
          .set({ emails: mergedEmails, isEmailVerified: verifiedAfterEmailChange(mergedEmails) })
          .where(eq(users.id, targetUserId));
      }

      const { summary, childStatus, aiRefused, droppedImageKeys } = await this.moveAthleteData(tx, orgId, sourceUser, targetUser, actorId);
      formReviewImageKeysToDelete = droppedImageKeys;
      summary.emailsMerged = newEmails.length;

      // Soft-delete the source user
      await tx.update(users)
        .set({
          deletedAt: new Date(),
          isActive: false,
          // Clear OAuth IDs to allow re-linking to target if needed
          googleId: null,
          appleId: null,
        })
        .where(eq(users.id, sourceUserId));

      // Create audit log inside transaction to ensure atomicity
      const auditLogResult = await tx.insert(auditLogs).values({
        userId: actorId,
        action: "profile_merge",
        resourceType: "user",
        resourceId: targetUserId,
        details: JSON.stringify({
          mergeId,
          sourceUserId,
          targetUserId,
          organizationId: orgId,
          summary,
          childStatusTaken: Object.keys(childStatus),
          aiRefused,
          sourceUserFullName: sourceUser.fullName,
          targetUserFullName: targetUser.fullName,
        }),
        ipAddress: context?.ipAddress ?? null,
        userAgent: context?.userAgent ?? null,
      }).returning({ id: auditLogs.id });

      return {
        summary,
        auditLogId: auditLogResult[0]?.id ?? mergeId,
      };
    });
    await deleteObjects(formReviewImageKeysToDelete);

    return {
      success: true,
      mergeId,
      summary: result.summary,
      auditLogId: result.auditLogId,
      targetUserId,
      sourceUserSoftDeleted: true,
    };
  }

  /**
   * Moves the data of an athlete whose join request was linked to an existing profile, under the rules of a merge. Runs in the
   * transaction of the approval; the caller deletes the returned images after the commit. The requester keeps only their own emails.
   */
  async linkProfiles(tx: Transaction, orgId: string, existingAthleteId: string, requesterId: string, actorId: string) {
    // The approval holds these locks already (it needs them before its other locks); this reads the rows as they are now
    const locked = await this.lockProfiles(tx, [existingAthleteId, requesterId]);
    const existing = locked.find(u => u.id === existingAthleteId);
    const requester = locked.find(u => u.id === requesterId);
    const [membership] = await tx.select({ role: userOrganizations.role }).from(userOrganizations)
      .where(and(eq(userOrganizations.userId, existingAthleteId), eq(userOrganizations.organizationId, orgId)));
    // Someone who can sign in may have claimed the account after the list was shown
    const hasSignIn = existing?.password || existing?.googleId || existing?.appleId;
    if (!requester || !existing?.isActive || existing.deletedAt || hasSignIn || membership?.role !== "athlete" || existingAthleteId === requesterId) {
      throw new Error("This request can no longer be approved");
    }
    await this.validateAuthorityAndConflicts(existing, requester, actorId, tx);
    return this.moveAthleteData(tx, orgId, existing, requester, actorId);
  }

  /** The first step of a merge: waits for other merges, deletions and bookings of either profile, and returns the rows as they are now */
  async lockProfiles(tx: Transaction, userIds: string[]): Promise<User[]> {
    await lockConsents(tx, userIds);
    return lockUsersAndMemberships(tx, userIds);
  }

  /** Everything a merge moves, except the emails. The caller has locked both profiles and checked that they may be merged */
  private async moveAthleteData(tx: Transaction, orgId: string, sourceUser: User, targetUser: User, actorId: string) {
    const sourceUserId = sourceUser.id;
    const targetUserId = targetUser.id;

    // 0. Child status, first: ages, bookings and public links below follow it
    const childStatus = childStatusFrom(sourceUser, targetUser);
    if (Object.keys(childStatus).length > 0) {
      await tx.update(users).set(childStatus).where(eq(users.id, targetUserId));
    }
    const merged = { ...targetUser, ...childStatus };
    const consentRevoked = merged.coppaStatus === 'consent_revoked';
    const aiRefused = await newestConsentRefusesAi(tx, [sourceUserId, targetUserId]);

    const summary = {
      measurementsTransferred: 0,
      teamMembershipsTransferred: 0,
      goalsTransferred: 0,
      achievementsTransferred: 0,
      wellnessResponsesTransferred: 0,
      eventRegistrationsTransferred: 0,
      evalReportsTransferred: 0,
      individualReportsTransferred: 0,
      athleteNotesTransferred: 0,
      formReviewsTransferred: 0,
      sessionBookingsTransferred: 0,
      sprintProfilesTransferred: 0,
      parentLinksTransferred: 0,
      parentalConsentsTransferred: 0,
      waiverSubmissionsTransferred: 0,
      emailsMerged: 0, // only mergeProfiles moves them
      sessionsInvalidated: 0,
    };

    // 1. Transfer measurements of every organization, and of none (update userId, keep submittedBy/verifiedBy unchanged)
    const measurementsResult = await tx.update(measurements)
      .set({ userId: targetUserId })
      .where(eq(measurements.userId, sourceUserId))
      .returning({ id: measurements.id });
    summary.measurementsTransferred = measurementsResult.length;
    await recalculateMeasurementAges(tx, eq(measurements.userId, targetUserId), { keepWhenUnknown: true });

    // 2. Transfer team memberships, past stints included
    summary.teamMembershipsTransferred = await mergeTeamMemberships(tx, sourceUserId, targetUserId);

    // 3. Transfer goals (skip duplicate metrics)
    const targetGoals = await tx.select({ metric: goals.metric })
      .from(goals)
      .where(eq(goals.userId, targetUserId));
    const targetMetrics = new Set(targetGoals.map(g => g.metric));

    const sourceGoals = await tx.select()
      .from(goals)
      .where(eq(goals.userId, sourceUserId));

    for (const goal of sourceGoals) {
      if (targetMetrics.has(goal.metric)) {
        await tx.delete(goals).where(eq(goals.id, goal.id));
      } else {
        await tx.update(goals)
          .set({ userId: targetUserId })
          .where(eq(goals.id, goal.id));
        summary.goalsTransferred++;
      }
    }

    // 4. Transfer achievements (skip duplicates: one per organization, like the unique constraint)
    const achievementKey = (a: { organizationId: string; achievementId: string }) => `${a.organizationId}|${a.achievementId}`;
    const targetAchievementsList = await tx.select({ organizationId: userAchievements.organizationId, achievementId: userAchievements.achievementId })
      .from(userAchievements)
      .where(eq(userAchievements.userId, targetUserId));
    const targetAchievementKeys = new Set(targetAchievementsList.map(achievementKey));

    const sourceAchievementsList = await tx.select()
      .from(userAchievements)
      .where(eq(userAchievements.userId, sourceUserId));

    for (const achievement of sourceAchievementsList) {
      if (targetAchievementKeys.has(achievementKey(achievement))) {
        await tx.delete(userAchievements).where(eq(userAchievements.id, achievement.id));
      } else {
        await tx.update(userAchievements)
          .set({ userId: targetUserId })
          .where(eq(userAchievements.id, achievement.id));
        summary.achievementsTransferred++;
      }
    }

    // 5. Transfer wellness responses (historical records)
    const wellnessResult = await tx.update(wellnessResponses)
      .set({ userId: targetUserId })
      .where(eq(wellnessResponses.userId, sourceUserId))
      .returning({ id: wellnessResponses.id });
    summary.wellnessResponsesTransferred = wellnessResult.length;

    // Both profiles may have answered the same request on the same day: keep the newest live row of each
    // (request, date), supersede the rest (never delete), as a standing-request resubmit would
    const liveRows = await tx.select({
      id: wellnessResponses.id,
      requestId: wellnessResponses.requestId,
      date: wellnessResponses.date,
      submittedAt: wellnessResponses.submittedAt,
    })
      .from(wellnessResponses)
      .where(and(
        eq(wellnessResponses.userId, targetUserId),
        isNotNull(wellnessResponses.requestId),
        isNull(wellnessResponses.supersededAt)
      ))
      .orderBy(desc(wellnessResponses.submittedAt), desc(wellnessResponses.id));
    const keptDays = new Set<string>();
    const supersededIds = liveRows.filter(r => {
      const key = `${r.requestId}|${r.date}`;
      if (keptDays.has(key)) return true;
      keptDays.add(key);
      return false;
    }).map(r => r.id);
    if (supersededIds.length > 0) {
      await tx.update(wellnessResponses)
        .set({ supersededAt: new Date() })
        .where(inArray(wellnessResponses.id, supersededIds));
    }

    // 6. Transfer event registrations (handle duplicates)
    const targetRegistrations = await tx.select({ eventId: eventRegistrations.eventId })
      .from(eventRegistrations)
      .where(eq(eventRegistrations.userId, targetUserId));
    const targetEventIds = new Set(targetRegistrations.map(r => r.eventId));

    const sourceRegistrations = await tx.select()
      .from(eventRegistrations)
      .where(eq(eventRegistrations.userId, sourceUserId));

    for (const reg of sourceRegistrations) {
      if (targetEventIds.has(reg.eventId)) {
        await tx.delete(eventRegistrations).where(eq(eventRegistrations.id, reg.id));
      } else {
        await tx.update(eventRegistrations)
          .set({ userId: targetUserId })
          .where(eq(eventRegistrations.id, reg.id));
        summary.eventRegistrationsTransferred++;
      }
    }

    // Transfer event invitations
    await tx.update(eventInvitations)
      .set({ userId: targetUserId })
      .where(eq(eventInvitations.userId, sourceUserId));

    // 8. Transfer report shares (handle duplicates)
    const targetShares = await tx.select({ reportId: reportShares.reportId })
      .from(reportShares)
      .where(eq(reportShares.athleteId, targetUserId));
    const targetReportIds = new Set(targetShares.map(s => s.reportId));

    const sourceShares = await tx.select()
      .from(reportShares)
      .where(eq(reportShares.athleteId, sourceUserId));

    for (const share of sourceShares) {
      if (targetReportIds.has(share.reportId)) {
        await tx.delete(reportShares).where(eq(reportShares.id, share.id));
      } else {
        await tx.update(reportShares)
          .set({ athleteId: targetUserId })
          .where(eq(reportShares.id, share.id));
      }
    }

    // 8b. Re-point the eval reports of EVERY organization (AM-FEAT-019): they name the athlete only in config.athleteId,
    // which COPPA deletion and export key on. The frozen config.model is a historical snapshot and stays as saved.
    const evalReportsResult = await tx.update(reports)
      .set({ config: sql`jsonb_set(${reports.config}, '{athleteId}', to_jsonb(${targetUserId}::text))` })
      .where(and(
        eq(reports.reportType, EVAL_REPORT_TYPE),
        sql`${reports.config}->>'athleteId' = ${sourceUserId}`,
      ))
      .returning({ id: reports.id });
    summary.evalReportsTransferred = evalReportsResult.length;

    // 8c. Re-point ALL individual reports keyed to the source athlete, in every organization: they name the
    // athlete only in config.athleteId, which COPPA deletion and export key on, so reports (and the coach notes
    // and AI insights on them) must follow the surviving athlete wherever they live.
    const individualReportsResult = await tx.update(reports)
      .set({ config: sql`jsonb_set(${reports.config}, '{athleteId}', to_jsonb(${targetUserId}::text))` })
      .where(and(
        eq(reports.reportType, 'individual'),
        sql`${reports.config}->>'athleteId' = ${sourceUserId}`,
      ))
      .returning({ id: reports.id });
    summary.individualReportsTransferred = individualReportsResult.length;
    // Links that moved to a flagged or revoked athlete follow that athlete's rule: sign-in only
    if (merged.isMinor || consentRevoked) await restrictPublicLinks(tx, targetUserId);

    // 8d. Re-point the source athlete's coaching notes in EVERY organization (AM-FEAT-025), like step 8c:
    // COPPA deletion and export key on athlete_id, so notes must follow the surviving athlete wherever they live.
    const athleteNotesResult = await tx.update(athleteNotes)
      .set({ athleteId: targetUserId })
      .where(eq(athleteNotes.athleteId, sourceUserId))
      .returning({ id: athleteNotes.id });
    summary.athleteNotesTransferred = athleteNotesResult.length;

    // 8d2. Re-point the source athlete's sprint form reviews in EVERY organization (AM-FEAT-028), like step 8d. A
    // review of a video the target already has in the same organization would break the unique
    // (organization_id, athlete_id, video_id) index: the target's row stays and the source's duplicate is dropped.
    // An image-only review (video_id null) never clashes. A dropped row's kinogram is deleted after the commit; a moved
    // row keeps its object (the key is organization + review id, neither changes).
    const droppedImageKeys = formReviewImageKeys(await tx.delete(athleteFormReviews).where(and(
      eq(athleteFormReviews.athleteId, sourceUserId),
      sql`EXISTS (SELECT 1 FROM ${athleteFormReviews} t WHERE t.athlete_id = ${targetUserId}
        AND t.organization_id = ${athleteFormReviews.organizationId} AND t.video_id = ${athleteFormReviews.videoId})`,
    )).returning(formReviewImageColumns));
    const formReviewsResult = await tx.update(athleteFormReviews)
      .set({ athleteId: targetUserId })
      .where(eq(athleteFormReviews.athleteId, sourceUserId))
      .returning({ id: athleteFormReviews.id });
    summary.formReviewsTransferred = formReviewsResult.length;

    // 8d3. Session and program data in EVERY organization (AM-FEAT-038), like step 8d
    summary.sessionBookingsTransferred = await mergeAthleteSessionData(tx, sourceUserId, targetUserId);

    // 8e. Re-point wellness request and schedule targets in EVERY organization and status, like step 8d: the
    // source's responses moved in step 5, so targets must name the surviving athlete for completion rates and
    // future scheduled requests. A target already listed keeps its place and the source is dropped (no duplicate).
    for (const table of [wellnessRequests, wellnessSchedules]) {
      await tx.update(table)
        .set({
          targetAthleteIds: sql`CASE WHEN ${targetUserId}::text = ANY(${table.targetAthleteIds})
            THEN array_remove(${table.targetAthleteIds}, ${sourceUserId}::text)
            ELSE array_replace(${table.targetAthleteIds}, ${sourceUserId}::text, ${targetUserId}::text) END`,
        })
        .where(sql`${sourceUserId}::text = ANY(${table.targetAthleteIds})`);
    }

    // 9. Transfer/merge athlete profile. Locked, so notes that are being saved are not overwritten with the old ones
    const [sourceProfile] = await tx.select()
      .from(athleteProfiles)
      .where(eq(athleteProfiles.userId, sourceUserId))
      .for('update');
    const [targetProfile] = await tx.select()
      .from(athleteProfiles)
      .where(eq(athleteProfiles.userId, targetUserId))
      .for('update');

    if (sourceProfile) {
      if (targetProfile) {
        // Merge notes
        const mergedCoachNotes = [targetProfile.coachNotes, sourceProfile.coachNotes]
          .filter(Boolean)
          .join("\n\n---\n\n");
        const mergedMedicalNotes = [targetProfile.medicalNotes, sourceProfile.medicalNotes]
          .filter(Boolean)
          .join("\n\n---\n\n");

        await tx.update(athleteProfiles)
          .set({
            coachNotes: mergedCoachNotes || null,
            medicalNotes: mergedMedicalNotes || null,
            emergencyContact: targetProfile.emergencyContact || sourceProfile.emergencyContact,
          })
          .where(eq(athleteProfiles.id, targetProfile.id));

        await tx.delete(athleteProfiles).where(eq(athleteProfiles.id, sourceProfile.id));
      } else {
        await tx.update(athleteProfiles)
          .set({ userId: targetUserId })
          .where(eq(athleteProfiles.id, sourceProfile.id));
      }
    }

    // 10. Consolidate Global Athlete links (an active link wins over a non-active one)
    const linkWithState = { id: userGlobalAthleteLinks.id, active: sql<boolean>`${activeGlobalAthleteLink}` };
    const [sourceLink] = await tx.select(linkWithState)
      .from(userGlobalAthleteLinks)
      .where(eq(userGlobalAthleteLinks.userId, sourceUserId));
    const [targetLink] = await tx.select(linkWithState)
      .from(userGlobalAthleteLinks)
      .where(eq(userGlobalAthleteLinks.userId, targetUserId));

    if (sourceLink) {
      if (targetLink && (targetLink.active || !sourceLink.active)) {
        // Both have links - keep the target's
        await tx.delete(userGlobalAthleteLinks).where(eq(userGlobalAthleteLinks.id, sourceLink.id));
      } else {
        if (targetLink) {
          await tx.delete(userGlobalAthleteLinks).where(eq(userGlobalAthleteLinks.id, targetLink.id));
        }
        // Transfer link to target
        await tx.update(userGlobalAthleteLinks)
          .set({ userId: targetUserId })
          .where(eq(userGlobalAthleteLinks.id, sourceLink.id));
      }
    }

    // 11. Transfer push subscriptions
    await tx.update(pushSubscriptions)
      .set({ userId: targetUserId })
      .where(eq(pushSubscriptions.userId, sourceUserId));

    // 12. Transfer user organization memberships
    // Delete source's membership in this org (target already has one, or the approval of the join request adds it)
    await tx.delete(userOrganizations)
      .where(and(
        eq(userOrganizations.userId, sourceUserId),
        eq(userOrganizations.organizationId, orgId)
      ));

    // Transfer any other org memberships
    const otherOrgMemberships = await tx.select()
      .from(userOrganizations)
      .where(eq(userOrganizations.userId, sourceUserId));

    // The lock does not stop a new membership, so another organization or a staff role may have arrived since the check above.
    // Known limit: the organizations of the moved rows are not read again (they have moved), so a row added elsewhere since that check is not seen
    await this.validateMergeAuthority(actorId, [sourceUser, targetUser], [], tx);

    // Batch query for target's org memberships
    const otherOrgIds = otherOrgMemberships.map(m => m.organizationId);
    const targetOrgMemberships = otherOrgIds.length > 0
      ? await tx.select()
          .from(userOrganizations)
          .where(and(
            eq(userOrganizations.userId, targetUserId),
            inArray(userOrganizations.organizationId, otherOrgIds)
          ))
      : [];
    const targetOrgIds = new Set(targetOrgMemberships.map(m => m.organizationId));

    for (const membership of otherOrgMemberships) {
      if (targetOrgIds.has(membership.organizationId)) {
        await tx.delete(userOrganizations).where(eq(userOrganizations.id, membership.id));
      } else {
        await tx.update(userOrganizations)
          .set({ userId: targetUserId })
          .where(eq(userOrganizations.id, membership.id));
      }
    }

    // 13. Consents, parent links, privacy requests, waivers, invitations, sprint profiles and identity in EVERY organization. After
    // step 10, which needs the proof in the verification tokens
    Object.assign(summary, await mergeAthleteIdentityData(tx, sourceUserId, targetUserId, consentRevoked));
    // A withdrawal keeps the date of the consent it changed, so a newer grant from the other profile would undo it
    if (aiRefused) {
      await tx.update(parentalConsents).set({ aiConsentGranted: false })
        .where(and(eq(parentalConsents.athleteUserId, targetUserId), eq(parentalConsents.status, 'confirmed')));
    }

    // 14. Transfer membership requests (handle duplicates)
    const targetRequests = await tx.select({ organizationId: membershipRequests.organizationId })
      .from(membershipRequests)
      .where(and(
        eq(membershipRequests.userId, targetUserId),
        eq(membershipRequests.status, "pending")
      ));
    const targetRequestOrgIds = new Set(targetRequests.map(r => r.organizationId));

    const sourceRequests = await tx.select()
      .from(membershipRequests)
      .where(eq(membershipRequests.userId, sourceUserId));

    for (const request of sourceRequests) {
      if (targetRequestOrgIds.has(request.organizationId) && request.status === "pending") {
        await tx.delete(membershipRequests).where(eq(membershipRequests.id, request.id));
      } else {
        await tx.update(membershipRequests)
          .set({ userId: targetUserId })
          .where(eq(membershipRequests.id, request.id));
      }
    }

    // 15. Delete notification preferences for source (keep target's)
    await tx.delete(notificationPreferences)
      .where(eq(notificationPreferences.userId, sourceUserId));

    // 16. Invalidate source user sessions
    summary.sessionsInvalidated = await deleteUserSessions(sourceUserId, tx);

    // 17. Delete account linking tokens (the other sign-in tokens: step 13)
    await tx.delete(accountLinkingTokens)
      .where(eq(accountLinkingTokens.userId, sourceUserId));

    return { summary, childStatus, aiRefused, droppedImageKeys };
  }

  /** Both are athletes in the organization, the actor may merge them and nothing blocks the merge */
  private async validateMergeable(
    orgId: string,
    sourceUser: User,
    targetUser: User,
    actorId: string,
    executor: Transaction | typeof db = db
  ): Promise<void> {
    await this.validateUsersAreOrgAthletes(orgId, sourceUser.id, targetUser.id);
    await this.validateAuthorityAndConflicts(sourceUser, targetUser, actorId, executor);
  }

  private async validateAuthorityAndConflicts(sourceUser: User, targetUser: User, actorId: string, executor: Transaction | typeof db): Promise<void> {
    const { organizationIds } = await rowsToMove(executor, sourceUser.id);
    await this.validateMergeAuthority(actorId, [sourceUser, targetUser], organizationIds, executor);

    const conflicts = await this.detectConflicts(sourceUser.id, targetUser.id, sourceUser, targetUser);
    const blockingConflicts = conflicts.filter(c => c.resolution === "blocked");
    if (blockingConflicts.length > 0) {
      throw new Error(`Cannot merge: ${blockingConflicts.map(c => c.description).join("; ")}`);
    }
  }

  /**
   * Validate the actor has org admin permissions for the organization
   */
  private async validateMergeAuthorization(orgId: string, actorId: string): Promise<void> {
    // Check if site admin
    const isSiteAdmin = await this.isSiteAdmin(actorId);
    if (isSiteAdmin) {
      return; // Site admins can merge in any org
    }

    // Check if org admin
    const userOrgs = await this.storage.getUserOrganizations(actorId);
    const orgMembership = userOrgs.find(uo => uo.organizationId === orgId);

    if (!orgMembership || orgMembership.role !== "org_admin") {
      throw new Error("Unauthorized: Only organization administrators can merge profiles");
    }
  }

  /**
   * Validate both users are athletes in the organization (not coaches/admins)
   */
  private async validateUsersAreOrgAthletes(
    orgId: string,
    sourceUserId: string,
    targetUserId: string
  ): Promise<void> {
    const [sourceOrgs, targetOrgs] = await Promise.all([
      this.storage.getUserOrganizations(sourceUserId),
      this.storage.getUserOrganizations(targetUserId),
    ]);

    const sourceOrgMembership = sourceOrgs.find(uo => uo.organizationId === orgId);
    const targetOrgMembership = targetOrgs.find(uo => uo.organizationId === orgId);

    if (!sourceOrgMembership) {
      throw new Error("Source user is not a member of this organization");
    }
    if (!targetOrgMembership) {
      throw new Error("Target user is not a member of this organization");
    }

    // Only allow merging athletes, not coaches or admins
    if (sourceOrgMembership.role !== "athlete") {
      throw new Error("Can only merge athlete profiles, not coaches or administrators");
    }
    if (targetOrgMembership.role !== "athlete") {
      throw new Error("Target profile must be an athlete, not a coach or administrator");
    }
  }

  /**
   * A merge moves the memberships and the data of every organization, so an org admin must be org admin of all of them: those
   * of both profiles' memberships and of the rows that move. Only a site admin may merge a profile that is staff anywhere.
   * The message does not say which profile or organization: the actor may have no access to it.
   */
  private async validateMergeAuthority(
    actorId: string,
    profiles: User[],
    rowOrganizationIds: string[],
    executor: Transaction | typeof db = db
  ): Promise<void> {
    if (await this.isSiteAdmin(actorId)) {
      return;
    }

    const memberships = await executor.select({ userId: userOrganizations.userId, organizationId: userOrganizations.organizationId, role: userOrganizations.role })
      .from(userOrganizations)
      .where(inArray(userOrganizations.userId, [actorId, ...profiles.map(p => p.id)]));
    const administered = new Set(memberships.filter(m => m.userId === actorId && m.role === "org_admin").map(m => m.organizationId));
    const ofProfiles = memberships.filter(m => m.userId !== actorId);

    if (ofProfiles.some(m => m.role !== "athlete") || profiles.some(p => p.isSiteAdmin || p.id === actorId)
      || [...ofProfiles.map(m => m.organizationId), ...rowOrganizationIds].some(id => !administered.has(id))) {
      throw new Error("Unauthorized: Only a site administrator can merge these profiles");
    }
  }

  /**
   * Gather profile data counts for preview, in every organization like the merge
   */
  private async gatherProfileData(userId: string): Promise<{
    measurementCount: number;
    teamMembershipCount: number;
    goalCount: number;
    achievementCount: number;
    wellnessResponseCount: number;
    eventRegistrationCount: number;
    hasGlobalAthleteLink: boolean;
    globalAthleteId?: string;
  }> {
    const [
      measurementCountResult,
      teamMembershipCountResult,
      goalCountResult,
      achievementCountResult,
      wellnessResponseCountResult,
      eventRegistrationCountResult,
      globalAthleteLinkResult,
    ] = await Promise.all([
      db.select({ count: sql<number>`count(*)::int` })
        .from(measurements)
        .where(eq(measurements.userId, userId)),

      db.select({ count: sql<number>`count(*)::int` })
        .from(userTeams)
        .where(eq(userTeams.userId, userId)),

      db.select({ count: sql<number>`count(*)::int` })
        .from(goals)
        .where(eq(goals.userId, userId)),

      db.select({ count: sql<number>`count(*)::int` })
        .from(userAchievements)
        .where(eq(userAchievements.userId, userId)),

      db.select({ count: sql<number>`count(*)::int` })
        .from(wellnessResponses)
        .where(eq(wellnessResponses.userId, userId)),

      db.select({ count: sql<number>`count(*)::int` })
        .from(eventRegistrations)
        .where(eq(eventRegistrations.userId, userId)),

      db.select()
        .from(userGlobalAthleteLinks)
        .where(eq(userGlobalAthleteLinks.userId, userId)),
    ]);

    const globalAthleteLink = globalAthleteLinkResult[0];

    return {
      measurementCount: measurementCountResult[0]?.count ?? 0,
      teamMembershipCount: teamMembershipCountResult[0]?.count ?? 0,
      goalCount: goalCountResult[0]?.count ?? 0,
      achievementCount: achievementCountResult[0]?.count ?? 0,
      wellnessResponseCount: wellnessResponseCountResult[0]?.count ?? 0,
      eventRegistrationCount: eventRegistrationCountResult[0]?.count ?? 0,
      hasGlobalAthleteLink: !!globalAthleteLink,
      globalAthleteId: globalAthleteLink?.globalAthleteId,
    };
  }

  /**
   * Detect conflicts between source and target profiles
   */
  private async detectConflicts(
    sourceUserId: string,
    targetUserId: string,
    sourceUser: User,
    targetUser: User
  ): Promise<MergeConflict[]> {
    const conflicts: MergeConflict[] = childStatusConflicts(sourceUser, targetUser)
      .map(description => ({ type: "child_status", description, resolution: "blocked" }));

    // Check for Global Athlete conflicts (blocking if different GAs); only active links conflict, the merge keeps the active one
    const [sourceLinkResult, targetLinkResult] = await Promise.all([
      db.select().from(userGlobalAthleteLinks)
        .where(and(eq(userGlobalAthleteLinks.userId, sourceUserId), activeGlobalAthleteLink)),
      db.select().from(userGlobalAthleteLinks)
        .where(and(eq(userGlobalAthleteLinks.userId, targetUserId), activeGlobalAthleteLink)),
    ]);

    const sourceLink = sourceLinkResult[0];
    const targetLink = targetLinkResult[0];

    if (sourceLink && targetLink &&
        sourceLink.globalAthleteId !== targetLink.globalAthleteId) {
      conflicts.push({
        type: "global_athlete_different",
        description: "Both profiles are linked to different Global Athletes. Resolve Global Athlete records before merging.",
        sourceData: { globalAthleteId: sourceLink.globalAthleteId },
        targetData: { globalAthleteId: targetLink.globalAthleteId },
        resolution: "blocked",
      });
    }

    // Check for OAuth conflicts (blocking if same provider with different IDs)
    // Google OAuth conflict
    if (sourceUser.googleId && targetUser.googleId &&
        sourceUser.googleId !== targetUser.googleId) {
      conflicts.push({
        type: "oauth_same_provider",
        description: "Both profiles have different Google accounts linked. This may indicate different people.",
        sourceData: { googleId: sourceUser.googleId },
        targetData: { googleId: targetUser.googleId },
        resolution: "blocked",
      });
    }

    // Apple OAuth conflict
    if (sourceUser.appleId && targetUser.appleId &&
        sourceUser.appleId !== targetUser.appleId) {
      conflicts.push({
        type: "oauth_same_provider",
        description: "Both profiles have different Apple accounts linked. This may indicate different people.",
        sourceData: { appleId: sourceUser.appleId },
        targetData: { appleId: targetUser.appleId },
        resolution: "blocked",
      });
    }

    // Check for measurement conflicts (same metric on same date) - informational
    // Get source measurements
    const sourceMeasurements = await db.select({
      metric: measurements.metric,
      date: measurements.date,
    })
      .from(measurements)
      .where(eq(measurements.userId, sourceUserId));

    // Get target measurements
    const targetMeasurements = await db.select({
      metric: measurements.metric,
      date: measurements.date,
    })
      .from(measurements)
      .where(eq(measurements.userId, targetUserId));

    // Find conflicts by comparing in-memory
    const targetMeasurementSet = new Set(
      targetMeasurements.map(m => `${m.metric}:${m.date}`)
    );
    const measurementConflicts = sourceMeasurements.filter(sm =>
      targetMeasurementSet.has(`${sm.metric}:${sm.date}`)
    );

    if (measurementConflicts.length > 0) {
      conflicts.push({
        type: "measurement_same_date",
        description: `${measurementConflicts.length} measurement(s) exist on the same date for the same metric. Both will be kept by default.`,
        sourceData: { count: measurementConflicts.length },
        resolution: "keep_both",
      });
    }

    // A parent's account is another person: a merge would mix their data and access with the athlete's
    const [asParent] = await db.select({ id: parentAthleteLinks.id }).from(parentAthleteLinks)
      .where(and(inArray(parentAthleteLinks.parentUserId, [sourceUserId, targetUserId]), eq(parentAthleteLinks.isActive, true)));
    if (asParent) {
      conflicts.push({
        type: "parent_account",
        description: "One of the profiles is the account of a parent or guardian, so it is not the same person as the athlete.",
        resolution: "blocked",
      });
    }

    return conflicts;
  }

  /**
   * Get OAuth providers for a user
   */
  private getOAuthProviders(user: User): string[] {
    const providers: string[] = [];
    if (user.googleId) providers.push("google");
    if (user.appleId) providers.push("apple");
    return providers;
  }

  /**
   * Detect indicators that suggest these might be different people
   * Returns warnings to display to the admin before they proceed
   */
  private detectDifferentPeopleIndicators(sourceUser: User, targetUser: User): string[] {
    const warnings: string[] = [];

    // Check for different birth years (strong indicator of different people)
    if (sourceUser.birthYear && targetUser.birthYear &&
        sourceUser.birthYear !== targetUser.birthYear) {
      const yearDiff = Math.abs(sourceUser.birthYear - targetUser.birthYear);
      if (yearDiff >= 2) {
        warnings.push(
          `⚠️ CAUTION: Birth years differ by ${yearDiff} years (${sourceUser.birthYear} vs ${targetUser.birthYear}). ` +
          `These may be different athletes who share a contact email.`
        );
      } else {
        warnings.push(
          `Birth years differ slightly (${sourceUser.birthYear} vs ${targetUser.birthYear}). ` +
          `Verify these are the same person.`
        );
      }
    }

    // Check for different genders
    if (sourceUser.gender && targetUser.gender &&
        sourceUser.gender !== targetUser.gender &&
        sourceUser.gender !== "Not Specified" && targetUser.gender !== "Not Specified") {
      warnings.push(
        `⚠️ CAUTION: Genders differ (${sourceUser.gender} vs ${targetUser.gender}). ` +
        `These may be different athletes.`
      );
    }

    // Check for significantly different names
    const sourceName = (sourceUser.fullName || "").toLowerCase().trim();
    const targetName = (targetUser.fullName || "").toLowerCase().trim();

    if (sourceName && targetName && !this.namesAreSimilar(sourceName, targetName)) {
      warnings.push(
        `⚠️ CAUTION: Names are significantly different ("${sourceUser.fullName}" vs "${targetUser.fullName}"). ` +
        `Ensure these profiles belong to the same person.`
      );
    }

    return warnings;
  }

  /**
   * Simple heuristic to check if two names are similar enough to be the same person
   * Accounts for nicknames, typos, and name variations
   */
  private namesAreSimilar(name1: string, name2: string): boolean {
    // Exact match
    if (name1 === name2) return true;

    // Split into parts and check for overlap
    const parts1 = name1.split(/\s+/).filter(p => p.length > 1);
    const parts2 = name2.split(/\s+/).filter(p => p.length > 1);

    // Check if last names match (most reliable)
    const lastName1 = parts1[parts1.length - 1];
    const lastName2 = parts2[parts2.length - 1];

    if (lastName1 && lastName2 && lastName1 !== lastName2) {
      // Last names don't match - likely different people
      return false;
    }

    // Check if at least one name part is shared
    const sharedParts = parts1.filter(p => parts2.includes(p));
    if (sharedParts.length === 0 && parts1.length > 0 && parts2.length > 0) {
      // No shared name parts - check for first name initial match
      const firstInitial1 = parts1[0]?.[0];
      const firstInitial2 = parts2[0]?.[0];
      if (firstInitial1 && firstInitial2 && firstInitial1 !== firstInitial2) {
        return false;
      }
    }

    return true;
  }
}

// Export singleton instance
export const profileMergeService = new ProfileMergeService();
