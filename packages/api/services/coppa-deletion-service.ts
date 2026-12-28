/**
 * COPPA Data Deletion Service
 *
 * Implements the COPPA Section 312.6 right-to-delete requirement:
 * parents may request deletion of their child's data at any time.
 *
 * Cascade delete order (respects FK constraints and data integrity):
 * 0.  Billing: subscriptions stay without the athlete and are cancelled in Stripe after the commit; offers are deleted,
 *     or kept without the athlete while a Checkout page may still be paid; EVERY organization; see athlete-billing-data.ts
 * 1.  Measurements for athlete
 * 2.  Wellness responses
 * 2b. Push subscriptions (endpoint URL, user agent — PII)
 * 2c. Notification preferences
 * 2d. Notification history (may contain PII in message body)
 * 2e. User achievements
 * 2f. Goals
 * 3.  Event registrations / invitations
 * 4.  Report shares (removes athlete from shared reports)
 * 5.  AI coaching insights (nulled on report snapshots — not hard-deleted)
 * 5b. Eval reports (code STEP 4c; reports.report_type = 'eval' with config.athleteId = athlete; shares/snapshots cascade)
 * 6.  Global athlete links (unlink from cross-org profile)
 * 6d. Athlete coaching notes (code STEP 6d, next to the athlete profile; notes in EVERY organization)
 * 6f. Session and program data (code STEP 5c): bookings, attendance, history, enrollments, pause settings, safety info,
 *     waiver records, queued emails; EVERY organization; see athlete-session-data.ts (retention question V5)
 * 7.  Organization memberships + membership requests (code STEP 6a) + team memberships
 * 8.  Parent-athlete links
 * 9.  Parental consent records (marked revoked — NOT deleted; retained for audit)
 * 10. User profile data → soft-delete (isActive=false, deletedAt=now)
 *     Retain minimal record for 5-year COPPA audit compliance.
 *
 * The COPPA audit log is NEVER deleted — it is retained for 5 years per
 * FTC guidance. The deletion completion is recorded as an audit entry.
 *
 * Security invariants:
 * - Only site_admin can process deletions
 * - The dataDeletionRequest record is updated BEFORE the cascade so it is
 *   not lost via user FK cascade (athleteUserId → users.id onDelete: cascade)
 */

import { eq, and, inArray, sql } from 'drizzle-orm';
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
import { reportShares, reportSnapshots, reports } from '@shared/schema/tables/reports';
import { athleteNotes } from '@shared/schema/tables/athlete-notes';
import { athleteFormReviews } from '@shared/schema/tables/athlete-form-reviews';
import { userGlobalAthleteLinks } from '@shared/schema/tables/global-athletes';
import { pushSubscriptions, notificationPreferences, notificationHistory } from '@shared/schema/tables/notifications';
import { userAchievements, goals } from '@shared/schema/tables/gamification';
import {
  COPPA_ACTIONS,
  getAuditRetentionDate,
  type CoppaAction,
} from '@shared/coppa-utils';
import { EVAL_REPORT_TYPE } from '@shared/eval-report-config';
import type { AuditParams } from './coppa-service';
import { deleteObjects, formReviewImageColumns, formReviewImageKeys } from './media-storage';
import { deleteAthleteSessionData, lockEvaluationRequests } from './athlete-session-data';
import { cancelBillingInStripe, deleteAthleteBilling, lockAthleteBilling, NO_STRIPE_BILLING } from './athlete-billing-data';
import { errorLabel } from '../lib/pg-error';
import { deleteUserSessions } from '../lib/session-helpers';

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
   * Idempotency: returns 409 if a pending request already exists for this athlete.
   */
  async initiateDeletionRequest(params: InitiateDeletionParams): Promise<InitiateDeletionResult> {
    const { athleteUserId, requestedByEmail, consentId, notes, actorUserId, ip } = params;

    try {
      // Verify athlete exists
      const athlete = await this.storage.getUser(athleteUserId);
      if (!athlete) {
        return { success: false, error: 'Athlete not found', statusCode: 404 };
      }

      // Check for existing pending request (prevent duplicates)
      const [existing] = await db.select({ id: dataDeletionRequests.id })
        .from(dataDeletionRequests)
        .where(and(
          eq(dataDeletionRequests.athleteUserId, athleteUserId),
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
        },
      });

      // Send confirmation email to requester
      const athleteName = `${athlete.firstName} ${athlete.lastName}`;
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
   * Execute the cascade deletion for a pending request.
   *
   * This is irreversible. Only site_admin may call this.
   *
   * Steps:
   * 1. Update request to 'processing' state first (before cascade destroys the record)
   * 2. Cascade delete in FK-safe order
   * 3. Soft-delete user record (retain for compliance audit)
   * 4. Update request to 'completed'
   * 5. Write audit log with list of deleted categories
   * 6. Send completion notification email
   */
  async processDeletion(
    requestId: string,
    processedBy: string,
    notes?: string,
    ip?: string,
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

    const athleteUserId = request.athleteUserId;
    if (!athleteUserId) {
      return { success: false, error: 'Deletion request has no associated athlete (already deleted)', statusCode: 400 };
    }
    const deletedCategories: string[] = [];

    try {
      // Run the entire cascade in a single transaction so partial deletes
      // are impossible. If any step fails, the whole thing rolls back.
      let imageKeys: string[] = [];
      let billing = NO_STRIPE_BILLING;
      await db.transaction(async (tx) => {
        // Before every other lock: a payment sync takes these before the user row
        await lockAthleteBilling(tx, [athleteUserId]);
        // The same for a coach who answers an evaluation request. Step 5c deletes them.
        await lockEvaluationRequests(tx, athleteUserId);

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

        // Lock the athlete's user row so coach-notes writes (which take FOR SHARE on it) either finish before this
        // transaction clears them or wait and then see the athlete deleted. Not FOR UPDATE: that blocks the foreign key check
        // of a payment sync that is saving a subscription, which can deadlock (see storage.deleteUser).
        await tx.select({ id: users.id }).from(users).where(eq(users.id, athleteUserId)).for('no key update');

        // STEP 0b: Take the athlete out of subscriptions and offers (AM-FEAT-039). After the lock on the user row, so a
        // subscription matched meanwhile is seen.
        const deletedBilling = await deleteAthleteBilling(tx, athleteUserId);
        billing = deletedBilling.stripe;
        deletedCategories.push(...deletedBilling.categories);

        // Now FOR UPDATE: a check-in or a booking in progress holds the row FOR KEY SHARE, which the lock above lets through.
        // It finishes first, so the steps below delete what it wrote. A payment sync has finished: it held the billing rows.
        await tx.select({ id: users.id }).from(users).where(eq(users.id, athleteUserId)).for('update');

        // STEP 1: Delete measurements
        const deletedMeasurements = await tx.delete(measurements)
          .where(eq(measurements.userId, athleteUserId))
          .returning({ id: measurements.id });
        if (deletedMeasurements.length > 0) {
          deletedCategories.push(`measurements (${deletedMeasurements.length})`);
        }

        // STEP 2: Delete wellness responses
        const deletedWellness = await tx.delete(wellnessResponses)
          .where(eq(wellnessResponses.userId, athleteUserId))
          .returning({ id: wellnessResponses.id });
        if (deletedWellness.length > 0) {
          deletedCategories.push(`wellness_responses (${deletedWellness.length})`);
        }

        // STEP 2b: Delete push subscriptions (contains endpoint URL, user agent — PII)
        const deletedPushSubs = await tx.delete(pushSubscriptions)
          .where(eq(pushSubscriptions.userId, athleteUserId))
          .returning({ id: pushSubscriptions.id });
        if (deletedPushSubs.length > 0) {
          deletedCategories.push(`push_subscriptions (${deletedPushSubs.length})`);
        }

        // STEP 2c: Delete notification preferences
        const deletedNotifPrefs = await tx.delete(notificationPreferences)
          .where(eq(notificationPreferences.userId, athleteUserId))
          .returning({ id: notificationPreferences.id });
        if (deletedNotifPrefs.length > 0) {
          deletedCategories.push(`notification_preferences (${deletedNotifPrefs.length})`);
        }

        // STEP 2d: Delete notification history (may contain PII in message body)
        const deletedNotifHistory = await tx.delete(notificationHistory)
          .where(eq(notificationHistory.userId, athleteUserId))
          .returning({ id: notificationHistory.id });
        if (deletedNotifHistory.length > 0) {
          deletedCategories.push(`notification_history (${deletedNotifHistory.length})`);
        }

        // STEP 2e: Delete user achievements
        const deletedAchievements = await tx.delete(userAchievements)
          .where(eq(userAchievements.userId, athleteUserId))
          .returning({ id: userAchievements.id });
        if (deletedAchievements.length > 0) {
          deletedCategories.push(`user_achievements (${deletedAchievements.length})`);
        }

        // STEP 2f: Delete goals
        const deletedGoals = await tx.delete(goals)
          .where(eq(goals.userId, athleteUserId))
          .returning({ id: goals.id });
        if (deletedGoals.length > 0) {
          deletedCategories.push(`goals (${deletedGoals.length})`);
        }

        // STEP 3: Delete event registrations
        const deletedRegistrations = await tx.delete(eventRegistrations)
          .where(eq(eventRegistrations.userId, athleteUserId))
          .returning({ id: eventRegistrations.id });
        if (deletedRegistrations.length > 0) {
          deletedCategories.push(`event_registrations (${deletedRegistrations.length})`);
        }

        // STEP 3b: Delete event invitations
        const deletedInvitations = await tx.delete(eventInvitations)
          .where(eq(eventInvitations.userId, athleteUserId))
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
          .where(eq(reportShares.athleteId, athleteUserId))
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

        // STEP 4b-2: Coach notes and result-note edits (and any AI insights derived from them) on EVERY individual report of this athlete,
        // shared or not. The athlete is named only in config.athleteId, so the shares above do not find them.
        // Unlike STEP 4b (shared reports only), this covers unshared rows; the overlap on shared rows is harmless.
        const clearedNotes = await tx.update(reports)
          .set({
            coachNotes: null,
            resultNotes: null,
            coachingInsights: null,
            coachingInsightsGeneratedAt: null,
            coachingInsightsModel: null,
          })
          .where(and(
            eq(reports.reportType, 'individual'),
            sql`${reports.config}->>'athleteId' = ${athleteUserId}`,
          ))
          .returning({ id: reports.id });
        if (clearedNotes.length > 0) {
          deletedCategories.push(`coach_notes_cleared (${clearedNotes.length} reports)`);
          // Public links serve a frozen copy (name, results, review videos) that clearing the report row does not reach
          await tx.delete(reportSnapshots).where(inArray(reportSnapshots.reportId, clearedNotes.map(r => r.id)));
        }

        // STEP 4c: Delete the athlete's eval reports, shared or not. The athlete is only named in
        // config.athleteId (no FK), so the user cascade never reaches them; report_shares and
        // report_snapshots cascade from reports.id. Like the other steps this is keyed on the user id, not the org.
        const deletedEvalReports = await tx.delete(reports)
          .where(and(
            eq(reports.reportType, EVAL_REPORT_TYPE),
            sql`${reports.config}->>'athleteId' = ${athleteUserId}`,
          ))
          .returning({ id: reports.id });
        if (deletedEvalReports.length > 0) {
          deletedCategories.push(`eval_reports (${deletedEvalReports.length})`);
        }

        // STEP 5: Unlink from global athlete profiles
        const deletedGlobalLinks = await tx.delete(userGlobalAthleteLinks)
          .where(eq(userGlobalAthleteLinks.userId, athleteUserId))
          .returning({ id: userGlobalAthleteLinks.id });
        if (deletedGlobalLinks.length > 0) {
          deletedCategories.push(`global_athlete_links (${deletedGlobalLinks.length})`);
        }

        // STEP 5c: Delete session and program data, in every organization (AM-FEAT-038). Before the memberships and parent
        // links, which tell which evaluation requests are the athlete's.
        deletedCategories.push(...await deleteAthleteSessionData(tx, athleteUserId));

        // STEP 6: Delete organization memberships
        const deletedOrgMemberships = await tx.delete(userOrganizations)
          .where(eq(userOrganizations.userId, athleteUserId))
          .returning({ id: userOrganizations.id });
        if (deletedOrgMemberships.length > 0) {
          deletedCategories.push(`organization_memberships (${deletedOrgMemberships.length})`);
        }

        // STEP 6a: Delete requests to join an organization, whatever their status
        const deletedMembershipRequests = await tx.delete(membershipRequests)
          .where(eq(membershipRequests.userId, athleteUserId))
          .returning({ id: membershipRequests.id });
        if (deletedMembershipRequests.length > 0) {
          deletedCategories.push(`membership_requests (${deletedMembershipRequests.length})`);
        }

        // STEP 6b: Delete team memberships
        const deletedTeamMemberships = await tx.delete(userTeams)
          .where(eq(userTeams.userId, athleteUserId))
          .returning({ id: userTeams.id });
        if (deletedTeamMemberships.length > 0) {
          deletedCategories.push(`team_memberships (${deletedTeamMemberships.length})`);
        }

        // STEP 6c: Delete athlete profile
        const deletedProfiles = await tx.delete(athleteProfiles)
          .where(eq(athleteProfiles.userId, athleteUserId))
          .returning({ id: athleteProfiles.id });
        if (deletedProfiles.length > 0) {
          deletedCategories.push(`athlete_profiles (${deletedProfiles.length})`);
        }

        // STEP 6d: Delete coaching notes about the athlete, in every organization (the user row is only
        // soft-deleted below, so the FK cascade would never reach them)
        const deletedNotes = await tx.delete(athleteNotes)
          .where(eq(athleteNotes.athleteId, athleteUserId))
          .returning({ id: athleteNotes.id });
        if (deletedNotes.length > 0) {
          deletedCategories.push(`athlete_notes (${deletedNotes.length})`);
        }

        // STEP 6e: Delete sprint form reviews of the athlete, in every organization (AM-FEAT-028). The YouTube video
        // itself is not removed and an exported URL still works. Kinogram objects are deleted after the commit (STEP 11b).
        const deletedFormReviews = await tx.delete(athleteFormReviews)
          .where(eq(athleteFormReviews.athleteId, athleteUserId))
          .returning(formReviewImageColumns);
        imageKeys = formReviewImageKeys(deletedFormReviews);
        if (deletedFormReviews.length > 0) {
          deletedCategories.push(`athlete_form_reviews (${deletedFormReviews.length})`);
        }

        // STEP 7: Delete parent-athlete links
        const deletedParentLinks = await tx.delete(parentAthleteLinks)
          .where(eq(parentAthleteLinks.athleteUserId, athleteUserId))
          .returning({ id: parentAthleteLinks.id });
        if (deletedParentLinks.length > 0) {
          deletedCategories.push(`parent_athlete_links (${deletedParentLinks.length})`);
        }

        // STEP 8: Revoke parental consent records (NOT deleted — retained for audit)
        // Update both 'confirmed' AND 'pending' consents so no record stays in an
        // open state after the athlete's data is deleted.
        const updatedConsents = await tx.update(parentalConsents)
          .set({ status: 'revoked', revokedAt: new Date() })
          .where(and(
            eq(parentalConsents.athleteUserId, athleteUserId),
            inArray(parentalConsents.status, ['confirmed', 'pending']),
          ))
          .returning({ id: parentalConsents.id });
        if (updatedConsents.length > 0) {
          deletedCategories.push(`parental_consent_revoked (${updatedConsents.length}, retained for audit)`);
        }

        // STEP 9: Write completion audit log BEFORE soft-deleting user.
        // coppaAuditLog has no FK on athleteUserId — it's a plain varchar.
        const retainUntil = getAuditRetentionDate();
        await tx.insert(coppaAuditLog).values({
          action: COPPA_ACTIONS.DATA_DELETION_COMPLETED,
          athleteUserId,
          actorUserId: processedBy,
          actorIp: ip ?? null,
          details: JSON.stringify({ requestId, deletedCategories }),
          retainUntil,
        });
        deletedCategories.push('coppa_audit_log (retained)');

        // STEP 10: Soft-delete user — retain minimal record for compliance, and sign out every session.
        await deleteUserSessions(athleteUserId, tx);
        await tx.update(users)
          .set({
            isActive: false,
            deletedAt: new Date(),
            coppaStatus: 'consent_revoked',
            // Clear PII fields while retaining the record
            firstName: '[Deleted]',
            lastName: '[Deleted]',
            fullName: '[Deleted]',
            username: `deleted_${athleteUserId.slice(0, 8)}_${Date.now()}`,
            // Set to a non-authenticable sentinel (not null) to satisfy
            // the users_must_have_auth_method CHECK constraint while preventing login.
            password: '$2b$10$DELETED_COPPA_ACCOUNT_NO_LOGIN_POSSIBLE',
            emails: [],
            isEmailVerified: false,
            phoneNumbers: null,
            birthDate: null,
            birthYear: null,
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
          .where(eq(users.id, athleteUserId));
        deletedCategories.push('user_pii_cleared');

        // STEP 11: Mark deletion request as completed.
        await tx.update(dataDeletionRequests)
          .set({
            status: 'completed',
            processedAt: new Date(),
            processedBy,
            notes: notes ?? request.notes,
          })
          .where(eq(dataDeletionRequests.id, requestId));
      });

      // STEP 11b: Delete the kinogram images of the deleted form reviews from the bucket (never fails the deletion;
      // a failure is logged and the orphan sweep removes the object later)
      await deleteObjects(imageKeys);

      // STEP 11c: Cancel in Stripe (never fails the deletion; the daily job retries)
      await cancelBillingInStripe(billing);

      // STEP 12: Send completion notification email (outside transaction —
      // email failures should not roll back the deletion or report failure)
      try {
        await this.emailService.sendDeletionCompletedNotification(request.requestedByEmail, {
          requestId,
          deletedCategories,
        });
      } catch (emailErr) {
        console.error('[COPPA Deletion] Deletion succeeded but notification email failed:', emailErr);
      }

      return { success: true, deletedCategories };
    } catch (error) {
      // Transaction rolled back — request stays in prior state
      if (error instanceof Error && error.message.startsWith('CONCURRENT_DELETION')) {
        return {
          success: false,
          error: 'Deletion request is already being processed by another request.',
          statusCode: 409,
        };
      }
      console.error('[COPPA Deletion] processDeletion failed:', errorLabel(error));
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
