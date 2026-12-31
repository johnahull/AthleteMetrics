/**
 * COPPA Data Deletion Service
 *
 * Implements the COPPA Section 312.6 right-to-delete requirement:
 * parents may request deletion of their child's data at any time.
 *
 * A deletion covers every account of the athlete: a profile merge or a linked join request leaves the old account behind, with
 * part of the data (accountCluster in athlete-identity-data.ts). "Athlete" below means all of these accounts.
 *
 * Cascade delete order (respects FK constraints and data integrity):
 * 1.  Measurements for athlete
 * 2.  Wellness responses
 * 2b. Push subscriptions (endpoint URL, user agent — PII)
 * 2c. Notification preferences
 * 2d. Notification history (may contain PII in message body)
 * 2e. User achievements
 * 2f. Goals
 * 3.  Event registrations / invitations
 * 4.  Report shares (removes athlete from shared reports)
 * 5.  AI coaching insights (nulled on team reports shared with the athlete — the report stays)
 * 5a. Individual reports of the athlete (code STEP 4b-2; shares/snapshots cascade)
 * 5b. Eval reports (code STEP 4c; reports.report_type = 'eval' with config.athleteId = athlete; shares/snapshots cascade)
 * 6.  Global athlete links (unlink from cross-org profile)
 * 6d. Athlete coaching notes (code STEP 6d, next to the athlete profile; notes in EVERY organization)
 * 6f. Session and program data (code STEP 5c): bookings, attendance, history, enrollments, pause settings, safety info,
 *     waiver records, queued emails; EVERY organization; see athlete-session-data.ts (retention question V5)
 * 6g. Identity data (code STEP 5d): the global athlete is emptied, not deleted; invitations, sign-in tokens, parent link
 *     requests, sprint profiles and public links of team reports that show the athlete; see athlete-identity-data.ts
 * 7.  Organization memberships + membership requests (code STEP 6a) + team memberships
 * 8.  Parent-athlete links
 * 9.  Parental consent records (marked revoked — NOT deleted; retained for audit)
 * 10. User profile data → soft-delete (isActive=false, deletedAt=now)
 *     Retain minimal record for 5-year COPPA audit compliance.
 *
 * The COPPA audit log is NEVER deleted — it is retained for 5 years per
 * FTC guidance. The deletion completion is recorded as an audit entry.
 *
 * Kept, and listed under `retained` in that entry and in the completion email: consents, waiver submissions, the emptied account,
 * privacy requests and logs. A new kind of kept record must be added there and to KEPT_AFTER_PRIVACY_DELETION.
 *
 * Security invariants:
 * - Only site_admin can process deletions
 * - The dataDeletionRequest record is updated BEFORE the cascade so it is
 *   not lost via user FK cascade (athleteUserId → users.id onDelete: cascade)
 */

import { eq, and, inArray, or, sql } from 'drizzle-orm';
import { db } from '../db';
import { BaseService } from './base-service';
import { EmailService } from './email-service';
import {
  dataDeletionRequests,
  parentalConsents,
  parentAthleteLinks,
  coppaAuditLog,
} from '@shared/schema/tables/coppa';
import { users, userTeams, athleteProfiles } from '@shared/schema/tables/core';
import { userOrganizations, membershipRequests } from '@shared/schema/tables/membership';
import { measurements } from '@shared/schema/tables/measurements';
import { wellnessResponses } from '@shared/schema/tables/wellness';
import { eventRegistrations, eventInvitations } from '@shared/schema/tables/events';
import { reportShares, reports } from '@shared/schema/tables/reports';
import { athleteNotes } from '@shared/schema/tables/athlete-notes';
import { athleteFormReviews } from '@shared/schema/tables/athlete-form-reviews';
import { userGlobalAthleteLinks } from '@shared/schema/tables/global-athletes';
import { pushSubscriptions, notificationPreferences, notificationHistory } from '@shared/schema/tables/notifications';
import { userAchievements, goals } from '@shared/schema/tables/gamification';
import { waiverSubmissions } from '@shared/schema/tables/waivers';
import { sessionBookings } from '@shared/schema/tables/training-sessions';
import { sprintFvProfiles } from '@shared/schema/tables/sprint-fv-profiles';
import {
  COPPA_ACTIONS,
  getAuditRetentionDate,
  type CoppaAction,
} from '@shared/coppa-utils';
import { EVAL_REPORT_TYPE } from '@shared/eval-report-config';
import type { AuditParams } from './coppa-service';
import { deleteObjects, formReviewImageColumns, formReviewImageKeys } from './media-storage';
import { deleteAthleteSessionData } from './athlete-session-data';
import {
  AccountReviewError, PRIVACY_DELETED_PASSWORD, accountCluster, accountsForRequest, deleteAthleteIdentityData, globalAthleteIdsOf, joinProblem,
} from './athlete-identity-data';
import { deleteUserSessions } from '../lib/session-helpers';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const sameIds = (a: string[], b: string[]) => a.length === b.length && new Set(a).size === b.length && b.every((id) => a.includes(id));

// ============================================================================
// Types
// ============================================================================

export interface InitiateDeletionParams {
  athleteUserId: string;
  requestedByEmail: string;
  consentId?: string;
  notes?: string;
  actorUserId?: string;
  ip?: string;
}

export interface InitiateDeletionResult {
  success: boolean;
  requestId?: string;
  emailSent?: boolean;
  error?: string;
  statusCode?: number;
}

export interface ProcessDeletionResult {
  success: boolean;
  deletedCategories?: string[];
  retained?: string[];
  error?: string;
  statusCode?: number;
}

export interface DeletionRequest {
  id: string;
  athleteUserId: string | null;
  requestedByEmail: string;
  consentId: string | null;
  status: string;
  requestedAt: Date;
  processedAt: Date | null;
  processedBy: string | null;
  notes: string | null;
}

// ============================================================================
// Service
// ============================================================================

export class CoppaDeletionService extends BaseService {
  private emailService = new EmailService();

  /**
   * Initiate a data deletion request.
   *
   * Can be called by:
   * - site_admin (authenticated)
   * - org_admin sharing an org with the athlete (authenticated)
   * - Public token-gated request (parent follows email link with consent token)
   *
   * Idempotency: returns 409 if a pending request already exists for any account of this athlete.
   */
  async initiateDeletionRequest(params: InitiateDeletionParams): Promise<InitiateDeletionResult> {
    const { athleteUserId, requestedByEmail, consentId, notes, actorUserId, ip } = params;

    try {
      // Also an account that staff deleted, or that was merged into another one: its data may still be there
      const covered = await accountsForRequest(athleteUserId);
      if (covered.error !== undefined) return { success: false, ...covered };
      const { accounts } = covered;
      if (!accounts.some((account) => account.isMinor)) {
        return { success: false, error: 'COPPA data deletion requests can only be submitted for minor athletes', statusCode: 400 };
      }

      // Check for existing pending request (prevent duplicates)
      const [existing] = await db.select({ id: dataDeletionRequests.id })
        .from(dataDeletionRequests)
        .where(and(
          inArray(dataDeletionRequests.athleteUserId, accounts.map((account) => account.id)),
          eq(dataDeletionRequests.status, 'pending'),
        ))
        .limit(1);

      if (existing) {
        return {
          success: false,
          error: 'A pending data deletion request already exists for this athlete.',
          statusCode: 409,
        };
      }

      // Create deletion request record
      const [request] = await db.insert(dataDeletionRequests).values({
        athleteUserId,
        requestedByEmail,
        consentId: consentId ?? null,
        status: 'pending',
        notes: notes ?? null,
      }).returning({ id: dataDeletionRequests.id });

      // Write audit log
      await this.writeDeletionAudit({
        action: COPPA_ACTIONS.DATA_DELETION_REQUESTED,
        athleteUserId,
        actorUserId: actorUserId ?? null,
        actorEmail: requestedByEmail,
        ip,
        details: {
          requestId: request.id,
          consentId: consentId ?? null,
          accountIds: accounts.map((account) => account.id),
        },
      });

      // Send confirmation email to requester
      const athlete = accounts.find((account) => account.id === athleteUserId);
      const athleteName = !athlete || athlete.alreadyDeleted ? 'the athlete' : `${athlete.firstName} ${athlete.lastName}`;
      let emailSent = false;
      try {
        emailSent = await this.emailService.sendDeletionRequestConfirmation(requestedByEmail, {
          athleteName,
          requestId: request.id,
        });
      } catch (emailErr) {
        console.error(`[COPPA Deletion] Confirmation email failed for request ${request.id}:`, emailErr);
      }

      return { success: true, requestId: request.id, emailSent };
    } catch (error) {
      console.error('[COPPA Deletion] initiateDeletionRequest failed:', error);
      return {
        success: false,
        error: 'Failed to initiate deletion request',
        statusCode: 500,
      };
    }
  }

  /**
   * Retrieve a deletion request by ID.
   */
  async getDeletionRequest(requestId: string): Promise<DeletionRequest | null> {
    const [request] = await db.select()
      .from(dataDeletionRequests)
      .where(eq(dataDeletionRequests.id, requestId))
      .limit(1);

    return request ?? null;
  }

  /**
   * The athlete of a request. A permanently deleted account is no longer on the request, but still on its audit entry; data
   * that names it can be left (accountCluster), so the request can still be processed.
   */
  private async athleteOf(request: DeletionRequest): Promise<string> {
    if (request.athleteUserId) return request.athleteUserId;
    const [entry] = await db.select({ athleteUserId: coppaAuditLog.athleteUserId }).from(coppaAuditLog)
      .where(and(eq(coppaAuditLog.action, COPPA_ACTIONS.DATA_DELETION_REQUESTED), sql`strpos(${coppaAuditLog.details}, ${`"requestId":"${request.id}"`}) > 0`))
      .limit(1);
    if (!entry?.athleteUserId) throw new AccountReviewError('The account was permanently deleted after this request, and no record says which one it was.');
    return entry.athleteUserId;
  }

  /**
   * The accounts that processing a request deletes, with the number of rows in the main tables, for the site admin to check
   * that they are one person. It is not the full list of what is deleted. accountsError says why the request cannot be
   * processed now; accounts is null when the accounts cannot be told.
   */
  async getAccounts(request: DeletionRequest) {
    const countBy = {
      measurements: measurements.userId, wellness_responses: wellnessResponses.userId, event_registrations: eventRegistrations.userId,
      sprint_fv_profiles: sprintFvProfiles.userId, goals: goals.userId, user_achievements: userAchievements.userId,
      athlete_notes: athleteNotes.athleteId, athlete_form_reviews: athleteFormReviews.athleteId, session_bookings: sessionBookings.athleteId,
      user_organizations: userOrganizations.userId, parent_athlete_links: parentAthleteLinks.athleteUserId, parental_consents: parentalConsents.athleteUserId,
    };
    try {
      const cluster = await accountCluster(db, await this.athleteOf(request));
      const accounts = await Promise.all(cluster.map(async ({ firstName: _first, lastName: _last, ...account }) => ({
        ...account,
        rowCounts: Object.fromEntries(await Promise.all(Object.entries(countBy).map(async ([name, column]) =>
          [name, await db.$count(column.table, eq(column, account.id))] as const))),
      })));
      return { accounts, accountsError: joinProblem(cluster) };
    } catch (error) {
      if (!(error instanceof AccountReviewError)) throw error;
      return { accounts: null, accountsError: error.message };
    }
  }

  /**
   * One lock order for everything that decides about an account: consents (as in confirmConsent), then users in id order,
   * then global athletes (globalAthleteIdsOf). Coach-notes writes take FOR SHARE on the user row, so they either finish
   * before the data is cleared or wait and then see the athlete deleted.
   */
  async lockAccounts(tx: Tx, accountIds: string[]): Promise<void> {
    await tx.select({ id: parentalConsents.id }).from(parentalConsents)
      .where(inArray(parentalConsents.athleteUserId, accountIds)).orderBy(parentalConsents.id).for('update');
    await tx.select({ id: users.id }).from(users).where(inArray(users.id, accountIds)).orderBy(users.id).for('update');
  }

  /**
   * Deletes or empties everything about these accounts of ONE athlete, in the caller's transaction, with an audit entry for
   * each account. The caller holds the locks (lockAccounts). Bucket objects are returned, to be deleted after the commit.
   */
  async deleteAccountData(
    tx: Tx,
    accountIds: string[],
    { requestId, processedBy, ip }: { requestId: string; processedBy: string; ip?: string },
  ): Promise<{ deletedCategories: string[]; retained: string[]; imageKeys: string[] }> {
    const deletedCategories: string[] = [];
    const globalAthleteIds = await globalAthleteIdsOf(tx, accountIds); // for STEP 5d, before its sources are deleted

    // STEP 1: Delete measurements
    const deletedMeasurements = await tx.delete(measurements)
      .where(inArray(measurements.userId, accountIds))
      .returning({ id: measurements.id });
    if (deletedMeasurements.length > 0) {
      deletedCategories.push(`measurements (${deletedMeasurements.length})`);
    }

    // STEP 2: Delete wellness responses
    const deletedWellness = await tx.delete(wellnessResponses)
      .where(inArray(wellnessResponses.userId, accountIds))
      .returning({ id: wellnessResponses.id });
    if (deletedWellness.length > 0) {
      deletedCategories.push(`wellness_responses (${deletedWellness.length})`);
    }

    // STEP 2b: Delete push subscriptions (contains endpoint URL, user agent — PII)
    const deletedPushSubs = await tx.delete(pushSubscriptions)
      .where(inArray(pushSubscriptions.userId, accountIds))
      .returning({ id: pushSubscriptions.id });
    if (deletedPushSubs.length > 0) {
      deletedCategories.push(`push_subscriptions (${deletedPushSubs.length})`);
    }

    // STEP 2c: Delete notification preferences
    const deletedNotifPrefs = await tx.delete(notificationPreferences)
      .where(inArray(notificationPreferences.userId, accountIds))
      .returning({ id: notificationPreferences.id });
    if (deletedNotifPrefs.length > 0) {
      deletedCategories.push(`notification_preferences (${deletedNotifPrefs.length})`);
    }

    // STEP 2d: Delete notification history (may contain PII in message body)
    const deletedNotifHistory = await tx.delete(notificationHistory)
      .where(inArray(notificationHistory.userId, accountIds))
      .returning({ id: notificationHistory.id });
    if (deletedNotifHistory.length > 0) {
      deletedCategories.push(`notification_history (${deletedNotifHistory.length})`);
    }

    // STEP 2e: Delete user achievements
    const deletedAchievements = await tx.delete(userAchievements)
      .where(inArray(userAchievements.userId, accountIds))
      .returning({ id: userAchievements.id });
    if (deletedAchievements.length > 0) {
      deletedCategories.push(`user_achievements (${deletedAchievements.length})`);
    }

    // STEP 2f: Delete goals
    const deletedGoals = await tx.delete(goals)
      .where(inArray(goals.userId, accountIds))
      .returning({ id: goals.id });
    if (deletedGoals.length > 0) {
      deletedCategories.push(`goals (${deletedGoals.length})`);
    }

    // STEP 3: Delete event registrations
    const deletedRegistrations = await tx.delete(eventRegistrations)
      .where(inArray(eventRegistrations.userId, accountIds))
      .returning({ id: eventRegistrations.id });
    if (deletedRegistrations.length > 0) {
      deletedCategories.push(`event_registrations (${deletedRegistrations.length})`);
    }

    // STEP 3b: Delete event invitations
    const deletedInvitations = await tx.delete(eventInvitations)
      .where(inArray(eventInvitations.userId, accountIds))
      .returning({ id: eventInvitations.id });
    if (deletedInvitations.length > 0) {
      deletedCategories.push(`event_invitations (${deletedInvitations.length})`);
    }

    // STEP 4: Delete report shares and collect affected report IDs.
    // We capture reportIds before deleting so we can null AI coaching
    // insights on those reports in step 4b.
    // A share row whose athleteId is this athlete is deleted here and counted under report_shares, including
    // shares of the athlete's own eval reports. Shares of those eval reports to OTHER accounts (athleteId is
    // someone else) are not matched here; they vanish with the reports.id cascade in step 4c and are not
    // counted separately, only under eval_reports.
    const deletedShares = await tx.delete(reportShares)
      .where(inArray(reportShares.athleteId, accountIds))
      .returning({ id: reportShares.id, reportId: reportShares.reportId });
    if (deletedShares.length > 0) {
      deletedCategories.push(`report_shares (${deletedShares.length})`);
    }

    // STEP 4b: Null AI coaching insights on affected reports.
    // AI coaching insights may contain analysis derived from this athlete's
    // measurements. We null the insights (not the report) to preserve the
    // report structure while removing the PII-derived analysis.
    const affectedReportIds = [...new Set(deletedShares.map(s => s.reportId))];
    if (affectedReportIds.length > 0) {
      await tx.update(reports)
        .set({
          coachingInsights: null,
          coachingInsightsGeneratedAt: null,
          coachingInsightsModel: null,
        })
        .where(inArray(reports.id, affectedReportIds));
      deletedCategories.push(`ai_coaching_insights_cleared (${affectedReportIds.length} reports)`);
    }

    // STEP 4b-2: Delete EVERY individual report of the athlete, shared or not: its name holds the athlete's name, and it holds
    // coach notes, result notes and AI insights. The athlete is named only in the config: athleteId, or in older rows the
    // only entry of athleteIds (or only accounts of this athlete). Shares and public links cascade from reports.id.
    const deletedIndividualReports = await tx.delete(reports)
      .where(and(
        eq(reports.reportType, 'individual'),
        sql`(${reports.config}->>'athleteId' IN ${accountIds} OR (${reports.config}->>'athleteId' IS NULL
          AND ${reports.config}->'athleteIds' <@ ${JSON.stringify(accountIds)}::jsonb AND ${reports.config}->'athleteIds' <> '[]'::jsonb))`,
      ))
      .returning({ id: reports.id });
    if (deletedIndividualReports.length > 0) {
      deletedCategories.push(`individual_reports (${deletedIndividualReports.length})`);
    }
    // Older rows about several athletes stay: they hold the id only.
    const keptReports = await tx.select({ id: reports.id }).from(reports)
      .where(and(eq(reports.reportType, 'individual'), or(...accountIds.map((id) => sql`${reports.config}->'athleteIds' @> jsonb_build_array(${id}::text)`))));

    // STEP 4c: Delete the athlete's eval reports, shared or not. The athlete is only named in
    // config.athleteId (no FK), so the user cascade never reaches them; report_shares and
    // report_snapshots cascade from reports.id. Like the other steps this is keyed on the user id, not the org.
    const deletedEvalReports = await tx.delete(reports)
      .where(and(
        eq(reports.reportType, EVAL_REPORT_TYPE),
        sql`${reports.config}->>'athleteId' IN ${accountIds}`,
      ))
      .returning({ id: reports.id });
    if (deletedEvalReports.length > 0) {
      deletedCategories.push(`eval_reports (${deletedEvalReports.length})`);
    }

    // STEP 5: Unlink from global athlete profiles
    const deletedGlobalLinks = await tx.delete(userGlobalAthleteLinks)
      .where(inArray(userGlobalAthleteLinks.userId, accountIds))
      .returning({ id: userGlobalAthleteLinks.id });
    if (deletedGlobalLinks.length > 0) {
      deletedCategories.push(`global_athlete_links (${deletedGlobalLinks.length})`);
    }

    // STEP 5c: Delete session and program data, in every organization (AM-FEAT-038). Before the memberships and parent
    // links, which tell which evaluation requests are the athlete's.
    deletedCategories.push(...await deleteAthleteSessionData(tx, accountIds));

    // STEP 5d: Delete identity data. After STEP 5c, which needs the proof in the verification tokens.
    deletedCategories.push(...await deleteAthleteIdentityData(tx, accountIds, globalAthleteIds));

    // STEP 6: Delete organization memberships
    const deletedOrgMemberships = await tx.delete(userOrganizations)
      .where(inArray(userOrganizations.userId, accountIds))
      .returning({ id: userOrganizations.id });
    if (deletedOrgMemberships.length > 0) {
      deletedCategories.push(`organization_memberships (${deletedOrgMemberships.length})`);
    }

    // STEP 6a: Delete requests to join an organization, whatever their status
    const deletedMembershipRequests = await tx.delete(membershipRequests)
      .where(inArray(membershipRequests.userId, accountIds))
      .returning({ id: membershipRequests.id });
    if (deletedMembershipRequests.length > 0) {
      deletedCategories.push(`membership_requests (${deletedMembershipRequests.length})`);
    }

    // STEP 6b: Delete team memberships
    const deletedTeamMemberships = await tx.delete(userTeams)
      .where(inArray(userTeams.userId, accountIds))
      .returning({ id: userTeams.id });
    if (deletedTeamMemberships.length > 0) {
      deletedCategories.push(`team_memberships (${deletedTeamMemberships.length})`);
    }

    // STEP 6c: Delete athlete profile
    const deletedProfiles = await tx.delete(athleteProfiles)
      .where(inArray(athleteProfiles.userId, accountIds))
      .returning({ id: athleteProfiles.id });
    if (deletedProfiles.length > 0) {
      deletedCategories.push(`athlete_profiles (${deletedProfiles.length})`);
    }

    // STEP 6d: Delete coaching notes about the athlete, in every organization (the user row is only
    // soft-deleted below, so the FK cascade would never reach them)
    const deletedNotes = await tx.delete(athleteNotes)
      .where(inArray(athleteNotes.athleteId, accountIds))
      .returning({ id: athleteNotes.id });
    if (deletedNotes.length > 0) {
      deletedCategories.push(`athlete_notes (${deletedNotes.length})`);
    }

    // STEP 6e: Delete sprint form reviews of the athlete, in every organization (AM-FEAT-028). The YouTube video
    // itself is not removed and an exported URL still works. Kinogram objects are deleted after the commit (STEP 11b).
    const deletedFormReviews = await tx.delete(athleteFormReviews)
      .where(inArray(athleteFormReviews.athleteId, accountIds))
      .returning(formReviewImageColumns);
    const imageKeys = formReviewImageKeys(deletedFormReviews);
    if (deletedFormReviews.length > 0) {
      deletedCategories.push(`athlete_form_reviews (${deletedFormReviews.length})`);
    }

    // STEP 7: Delete parent-athlete links
    const deletedParentLinks = await tx.delete(parentAthleteLinks)
      .where(inArray(parentAthleteLinks.athleteUserId, accountIds))
      .returning({ id: parentAthleteLinks.id });
    if (deletedParentLinks.length > 0) {
      deletedCategories.push(`parent_athlete_links (${deletedParentLinks.length})`);
    }

    // STEP 8: Revoke parental consent records (NOT deleted — retained for audit)
    // Update both 'confirmed' AND 'pending' consents so no record stays in an
    // open state after the athlete's data is deleted.
    await tx.update(parentalConsents)
      .set({ status: 'revoked', revokedAt: new Date() })
      .where(and(
        inArray(parentalConsents.athleteUserId, accountIds),
        inArray(parentalConsents.status, ['confirmed', 'pending']),
      ));

    // What stays, in words for the parent. Waivers, logs, videos and unlinked records are always named: they can be there
    // without a link to the account.
    const consentCount = await tx.$count(parentalConsents, inArray(parentalConsents.athleteUserId, accountIds));
    const waiverCount = await tx.$count(waiverSubmissions, inArray(waiverSubmissions.athleteUserId, accountIds));
    const retained = [
      ...(consentCount > 0 ? [`Parental consent records, with the email address, IP address and browser details of the parent; none is active any more (${consentCount})`] : []),
      `Any signed waivers, with the names, birth date and contact details on them${waiverCount > 0 ? ` (${waiverCount} linked to the account)` : ''}`,
      'Privacy requests and their log, with the email address, IP address and browser details of the person who asked',
      'Logs of account activity and security, which can hold names, email addresses, IP addresses and browser details',
      'Videos that a coach posted on YouTube: they stay online there',
      'Invitations and import previews that are not linked to the account, which can name the athlete',
      'The emptied account, without a name, birth date or contact details',
      ...(keptReports.length > 0 ? [`Reports about several athletes, which hold only an internal id (${keptReports.length})`] : []),
    ];

    // STEP 9: Write completion audit log BEFORE soft-deleting user.
    // coppaAuditLog has no FK on athleteUserId — it's a plain varchar.
    const retainUntil = getAuditRetentionDate();
    await tx.insert(coppaAuditLog).values(accountIds.map((athleteUserId) => ({
      action: COPPA_ACTIONS.DATA_DELETION_COMPLETED,
      athleteUserId,
      actorUserId: processedBy,
      actorIp: ip ?? null,
      details: JSON.stringify({ requestId, accountIds, deletedCategories, retained, keptReportsAboutSeveralAthletes: keptReports.length }),
      retainUntil,
    })));

    // STEP 10: Soft-delete user — retain minimal record for compliance, and sign out every session.
    for (const id of accountIds) await deleteUserSessions(id, tx);
    await tx.update(users)
      .set({
        isActive: false,
        deletedAt: sql`COALESCE(${users.deletedAt}, now())`, // a merge or staff may have deleted it before
        coppaStatus: 'consent_revoked',
        // Clear PII fields while retaining the record
        firstName: '[Deleted]',
        lastName: '[Deleted]',
        fullName: '[Deleted]',
        username: sql`'deleted_' || left(${users.id}, 8) || ${`_${Date.now()}`}::text`,
        // Set to a non-authenticable sentinel (not null) to satisfy
        // the users_must_have_auth_method CHECK constraint while preventing login.
        password: PRIVACY_DELETED_PASSWORD,
        emails: [],
        isEmailVerified: false,
        phoneNumbers: null,
        birthDate: null,
        birthYear: null,
        graduationYear: null,
        gender: null,
        school: null,
        sports: null,
        positions: null,
        height: null,
        weight: null,
        googleId: null,
        appleId: null,
        oauthEmail: null,
        parentEmail: null,
        mfaSecret: null,
        backupCodes: null,
      })
      .where(inArray(users.id, accountIds));
    deletedCategories.push('user_pii_cleared');

    return { deletedCategories, retained, imageKeys };
  }

  /**
   * Execute the cascade deletion for a pending request.
   *
   * This is irreversible. Only site_admin may call this. It covers every account of the athlete. When there are several,
   * or one was permanently deleted, accountIds must name exactly those: the site admin has seen them (getAccounts), so a wrong
   * merge is noticed. Joined accounts of which one is staff or a parent are refused (joinProblem).
   *
   * Steps:
   * 1. Lock the accounts and check that they are still the same
   * 2. Update request to 'processing' state (before cascade destroys the record)
   * 3. Cascade delete in FK-safe order, soft-delete the user records, write the audit log
   * 4. Update every pending request of these accounts to 'completed'
   * 5. Send completion notification emails
   */
  async processDeletion(
    requestId: string,
    processedBy: string,
    notes?: string,
    ip?: string,
    accountIds?: string[],
  ): Promise<ProcessDeletionResult> {
    // Verify request exists and is pending
    const request = await this.getDeletionRequest(requestId);
    if (!request) {
      return { success: false, error: 'Deletion request not found', statusCode: 404 };
    }

    if (request.status !== 'pending') {
      return {
        success: false,
        error: `Deletion request is already ${request.status}. Only pending requests can be processed.`,
        statusCode: 409,
      };
    }

    try {
      const athleteUserId = await this.athleteOf(request);
      const checkedAccounts = async (executor: Pick<typeof db, 'select'>) => {
        const accounts = await accountCluster(executor, athleteUserId);
        const problem = joinProblem(accounts);
        if (problem) throw new AccountReviewError(problem);
        return accounts;
      };
      const expected = await checkedAccounts(db);
      const expectedIds = expected.map((account) => account.id);
      if (accountIds ? !sameIds(accountIds, expectedIds) : expected.length > 1 || expected[0].missing) {
        return {
          success: false,
          error: 'This athlete has several accounts, one was permanently deleted (its data can still be there), or the accounts changed. Check the accounts of the request and send their ids as accountIds.',
          statusCode: 409,
        };
      }

      // Run the entire cascade in a single transaction so partial deletes
      // are impossible. If any step fails, the whole thing rolls back.
      const { deletedCategories, retained, imageKeys, otherRequests } = await db.transaction(async (tx) => {
        await this.lockAccounts(tx, expectedIds);
        // A merge that finished while this waited is visible now
        const lockedIds = (await checkedAccounts(tx)).map((account) => account.id);
        if (!sameIds(lockedIds, expectedIds)) throw new AccountReviewError('The accounts of this athlete changed. Check them again.');

        // STEP 0: Mark as 'processing' BEFORE cascade deletes anything.
        // Use WHERE status='pending' as an optimistic lock — if two concurrent
        // callers both pass the pre-transaction status check, only the first
        // one to reach this UPDATE wins. The second gets zero rows back and
        // aborts the transaction, preventing a double-deletion.
        const [claimedRequest] = await tx.update(dataDeletionRequests)
          .set({ status: 'processing' })
          .where(and(
            eq(dataDeletionRequests.id, requestId),
            eq(dataDeletionRequests.status, 'pending'),
          ))
          .returning({ id: dataDeletionRequests.id });

        if (!claimedRequest) {
          // Another concurrent request already claimed this deletion — abort.
          throw new Error('CONCURRENT_DELETION: request was already claimed by another process');
        }

        const deleted = await this.deleteAccountData(tx, expectedIds, { requestId, processedBy, ip });

        // STEP 11: Mark deletion request as completed, and any other pending one for these accounts.
        await tx.update(dataDeletionRequests)
          .set({
            status: 'completed',
            processedAt: new Date(),
            processedBy,
            notes: notes ?? request.notes,
          })
          .where(eq(dataDeletionRequests.id, requestId));
        const otherRequests = await tx.update(dataDeletionRequests)
          .set({ status: 'completed', processedAt: new Date(), processedBy })
          .where(and(inArray(dataDeletionRequests.athleteUserId, expectedIds), eq(dataDeletionRequests.status, 'pending')))
          .returning({ id: dataDeletionRequests.id, requestedByEmail: dataDeletionRequests.requestedByEmail });
        return { ...deleted, otherRequests };
      });

      // STEP 11b: Delete the kinogram images of the deleted form reviews from the bucket (never fails the deletion;
      // a failure is logged and the orphan sweep removes the object later)
      await deleteObjects(imageKeys);

      // STEP 12: Send completion notification email (outside transaction —
      // email failures should not roll back the deletion or report failure)
      for (const { id, requestedByEmail } of [request, ...otherRequests]) {
        try {
          await this.emailService.sendDeletionCompletedNotification(requestedByEmail, { requestId: id, deletedCategories, retained });
        } catch (emailErr) {
          console.error('[COPPA Deletion] Deletion succeeded but notification email failed:', emailErr);
        }
      }

      return { success: true, deletedCategories, retained };
    } catch (error) {
      // Transaction rolled back — request stays in prior state
      if (error instanceof Error && error.message.startsWith('CONCURRENT_DELETION')) {
        return {
          success: false,
          error: 'Deletion request is already being processed by another request.',
          statusCode: 409,
        };
      }
      if (error instanceof AccountReviewError) return { success: false, error: error.message, statusCode: 409 };
      console.error('[COPPA Deletion] processDeletion failed:', error);
      return {
        success: false,
        error: 'Failed to process deletion',
        statusCode: 500,
      };
    }
  }

  /**
   * Write a COPPA audit log entry for deletion events.
   * Delegates to the same pattern as coppa-service.ts writeCoppaAudit.
   */
  private async writeDeletionAudit(params: AuditParams): Promise<void> {
    const retainUntil = getAuditRetentionDate();
    const detailsJson = params.details ? JSON.stringify(params.details) : null;

    await db.insert(coppaAuditLog).values({
      action: params.action,
      athleteUserId: params.athleteUserId ?? null,
      consentId: params.consentId ?? null,
      actorUserId: params.actorUserId ?? null,
      actorEmail: params.actorEmail ?? null,
      actorIp: params.ip ?? null,
      actorUserAgent: params.userAgent ?? null,
      details: detailsJson,
      retainUntil,
    });
  }
}

export const coppaDeletionService = new CoppaDeletionService();
