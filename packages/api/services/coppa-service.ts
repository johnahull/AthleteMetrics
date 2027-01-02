/**
 * COPPA Compliance Service
 *
 * Manages the verifiable parental consent (VPC) lifecycle for under-13 athletes.
 * Mirrors the architectural pattern of oauth-service.ts.
 *
 * Security invariants enforced here:
 * - Raw tokens NEVER stored in DB — only SHA-256 hashes
 * - Token verification is timing-safe (constant-time hash comparison)
 * - aiConsentGranted === null/undefined → canAccessAI = false (fail closed)
 * - coppaStatus must be 'consented' AND aiConsentGranted === true for AI access, unless coppaStatus is
 *   'not_applicable' AND the birth date (or year) proves 13+
 */

import crypto from 'crypto';
import { isDeepStrictEqual } from 'util';
import { eq, and, or, gt, isNull, notExists, sql, inArray } from 'drizzle-orm';
import { db } from '../db';
import { deleteUserSessions } from '../lib/session-helpers';
import { BaseService } from './base-service';
import { EmailService } from './email-service';
import { lockConsents } from './athlete-identity-merge';
import { endFutureBookings } from './session-booking-service';
import {
  parentalConsents,
  parentAthleteLinks,
  coppaAuditLog,
} from '@shared/schema/tables/coppa';
import { users, organizations } from '@shared/schema/tables/core';
import { membershipRequests, userOrganizations } from '@shared/schema/tables/membership';
import { reports, reportSnapshots } from '@shared/schema/tables/reports';
import type { ParentalConsent, ConsentStatus } from '@shared/schema';
import {
  isUnder13,
  birthYearProvesAge, isUnderAgeOrUnknownDob,
  COPPA_AGE_THRESHOLD,
  getConsentTokenExpiry,
  getAuditRetentionDate,
  COPPA_ACTIONS,
  type CoppaAction,
  type ConsentJoinRequest,
} from '@shared/coppa-utils';

// ============================================================================
// Types
// ============================================================================

export interface BlockedFromAI {
  id: string;
  name: string;
  reason: 'not_found' | 'age_unknown' | 'consent_required';
}

export interface InitiateConsentParams {
  athleteUserId: string;
  parentEmail: string;
  organizationId?: string;
  ip?: string;
  userAgent?: string;
  /** Only while the athlete waits for the consent of this parent. Otherwise nothing changes, and the result has `answered`. */
  onlyIfWaiting?: boolean;
}

export interface InitiateConsentResult {
  success: boolean;
  /** onlyIfWaiting: the parent answered meanwhile, or another parent email is on file */
  answered?: boolean;
  consentId?: string;
  error?: string;
  emailSent?: boolean;
}

export interface VerifyTokenResult {
  valid: boolean;
  consent?: ParentalConsent;
  error?: string;
  /** HTTP status code to return (404, 400, 410, 200) */
  statusCode?: number;
}

/** Typed result for verifyConfirmedToken — avoids coupling to error message strings */
export type VerifyConfirmedTokenResult =
  | { confirmed: true; consent: ParentalConsent }
  | { confirmed: false; reason: 'not_found' | 'expired' | 'revoked' | 'pending' | 'error' };

export interface ConfirmConsentParams {
  consentId: string;
  aiConsentGranted: boolean;
  /** What the parent was shown; when given, consent is refused if it no longer matches */
  shownJoinRequests?: ConsentJoinRequest[];
  ip?: string;
  userAgent?: string;
}

export interface ConfirmConsentResult {
  success: boolean;
  error?: string;
  /** HTTP status when it is not 400 */
  statusCode?: number;
}

export interface AuditParams {
  action: CoppaAction;
  athleteUserId?: string | null;
  consentId?: string | null;
  actorUserId?: string | null;
  actorEmail?: string | null;
  ip?: string | null;
  userAgent?: string | null;
  details?: Record<string, unknown>;
}

// ============================================================================
// Service
// ============================================================================

/** Public links are frozen copies (name, results, review videos): without consent they need a sign-in. */
export async function restrictPublicLinks(tx: Pick<typeof db, 'select' | 'update'>, athleteUserId: string): Promise<void> {
  await tx.update(reportSnapshots)
    .set({ publicAccessRestricted: true })
    .where(inArray(reportSnapshots.reportId, tx.select({ id: reports.id }).from(reports).where(and(
      eq(reports.reportType, 'individual'),
      sql`${reports.config}->>'athleteId' = ${athleteUserId}`,
    ))));
}

/** On a full tie a refusal (false) sorts before a grant, so the stricter answer wins */
const NEWEST_CONSENT_FIRST = sql`${parentalConsents.confirmedAt} DESC NULLS LAST, ${parentalConsents.createdAt} DESC, ${parentalConsents.aiConsentGranted} ASC NULLS FIRST`;

/** Whether the newest confirmed consent of at least one of these athletes refuses AI */
export async function newestConsentRefusesAi(tx: Pick<typeof db, 'selectDistinctOn'>, athleteUserIds: string[]): Promise<boolean> {
  const newest = await tx.selectDistinctOn([parentalConsents.athleteUserId], { aiConsentGranted: parentalConsents.aiConsentGranted })
    .from(parentalConsents)
    .where(and(inArray(parentalConsents.athleteUserId, athleteUserIds), eq(parentalConsents.status, 'confirmed')))
    .orderBy(parentalConsents.athleteUserId, NEWEST_CONSENT_FIRST);
  return newest.some((c) => c.aiConsentGranted === false);
}

export class CoppaService extends BaseService {
  private emailService = new EmailService();

  /**
   * Hash a raw token for safe DB storage.
   * The raw token lives only in memory and in the email link — never in the DB.
   */
  private hashToken(rawToken: string): string {
    return crypto.createHash('sha256').update(rawToken).digest('hex');
  }

  /**
   * Generate a cryptographically secure raw token (64 hex chars = 256 bits).
   */
  private generateRawToken(): string {
    return crypto.randomBytes(32).toString('hex');
  }

  /**
   * Initiate the VPC flow for an under-13 athlete:
   * 1. Generate token + hash
   * 2. Expire any existing pending consents (deduplication)
   * 3. Store consent record (hash only) — within transaction
   * 4. Update user coppaStatus → 'pending_consent' — within transaction
   * 5. Upsert parent-athlete link, move pending join requests to the token's expiry — within transaction
   * 6. Write audit log
   * 7. Send parental consent email (with raw token in link)
   *
   * All DB writes (steps 2-5) are wrapped in a single transaction. Without this,
   * a crash after writing the consent record but before updating the user would
   * leave the athlete with coppaStatus='not_applicable' while a consent record
   * exists — they could log in without parental consent (COPPA violation).
   */
  async initiateConsent(params: InitiateConsentParams): Promise<InitiateConsentResult> {
    const { athleteUserId, parentEmail, organizationId, ip, userAgent, onlyIfWaiting } = params;

    try {
      const rawToken = this.generateRawToken();
      const tokenHash = this.hashToken(rawToken);
      const expiresAt = getConsentTokenExpiry();

      let consentId: string;

      // Wrap all DB writes in a transaction — atomic initiation prevents partial state
      await db.transaction(async (tx) => {
        // Expire any existing pending consents (deduplication — prevents multiple active tokens)
        await tx.update(parentalConsents)
          .set({ status: 'expired' as ConsentStatus })
          .where(and(
            eq(parentalConsents.athleteUserId, athleteUserId),
            eq(parentalConsents.status, 'pending'),
          ));

        // Create new consent record (hash only — never raw token)
        const [consent] = await tx.insert(parentalConsents).values({
          athleteUserId,
          organizationId: organizationId ?? null,
          parentEmail,
          tokenHash,
          status: 'pending',
          expiresAt,
          initiatedIp: ip ?? null,
          initiatedUserAgent: userAgent ?? null,
        }).returning({ id: parentalConsents.id });

        consentId = consent.id;

        // Update user COPPA status and link to consent record
        const updated = await tx.update(users)
          .set({
            coppaStatus: 'pending_consent',
            isMinor: true,
            parentEmail,
            parentConsentId: consent.id,
          })
          .where(and(
            eq(users.id, athleteUserId),
            onlyIfWaiting ? and(eq(users.coppaStatus, 'pending_consent'), sql`lower(trim(${users.parentEmail})) = lower(trim(${parentEmail}))`) : undefined,
          ))
          .returning({ id: users.id });
        if (onlyIfWaiting && updated.length === 0) throw new Error('CONSENT_ANSWERED');

        // A join request waits on this consent, so it must live as long as the new token (also after a resend)
        await tx.update(membershipRequests)
          .set({ expiresAt })
          .where(and(eq(membershipRequests.userId, athleteUserId), eq(membershipRequests.status, 'pending')));
        await restrictPublicLinks(tx, athleteUserId);

        // Upsert parent-athlete link (unique on parentEmail+athleteUserId)
        await tx.insert(parentAthleteLinks).values({
          parentEmail,
          athleteUserId,
          organizationId: organizationId ?? null,
          consentId: consent.id,
        }).onConflictDoUpdate({
          target: [parentAthleteLinks.parentEmail, parentAthleteLinks.athleteUserId],
          set: { consentId: consent.id, organizationId: organizationId ?? null, isActive: true },
        });
      });

      // Post-transaction steps: audit log and email.
      // These must NOT cause the operation to report failure if the transaction succeeded.
      let emailSent = false;
      try {
        await this.writeCoppaAudit({
          action: COPPA_ACTIONS.CONSENT_INITIATED,
          athleteUserId,
          consentId: consentId!,
          actorUserId: athleteUserId,
          ip,
          userAgent,
          details: { parentEmail, organizationId: organizationId ?? null },
        });
      } catch (auditErr) {
        console.error(`[COPPA] Audit log write failed for initiateConsent (athlete ${athleteUserId}):`, auditErr);
      }

      try {
        const athlete = await this.storage.getUser(athleteUserId);
        emailSent = await this.emailService.sendParentalConsentRequest(parentEmail, {
          athleteName: athlete ? `${athlete.firstName} ${athlete.lastName}` : 'an athlete',
          consentToken: rawToken,
          consentId: consentId!,
          expiresAt,
          joinRequests: await this.getPendingJoinRequests(athleteUserId),
        });

        if (!emailSent) {
          console.error(`[COPPA] Consent email failed to send for athlete ${athleteUserId} to ${parentEmail}`);
        }
      } catch (emailErr) {
        console.error(`[COPPA] Email send threw for athlete ${athleteUserId}:`, emailErr);
      }

      return { success: true, consentId: consentId!, emailSent };
    } catch (error) {
      if (error instanceof Error && error.message === 'CONSENT_ANSWERED') {
        return { success: false, answered: true, error: 'The parent already answered.' };
      }
      console.error('[COPPA] initiateConsent failed:', error);
      return {
        success: false,
        error: 'Failed to initiate consent',
      };
    }
  }

  /**
   * Organizations the athlete asked to join, for the consent email and page: what granting consent will do.
   * autoApprove mirrors storage.approvePendingAutoJoinRequests, which confirmConsent runs.
   */
  async getPendingJoinRequests(athleteUserId: string, executor: Pick<typeof db, 'select'> = db): Promise<ConsentJoinRequest[]> {
    return await executor.select({
      organizationName: organizations.name,
      autoApprove: sql<boolean>`${organizations.autoApproveRequests} AND ${organizations.allowMembershipRequests}`,
    })
      .from(membershipRequests)
      .innerJoin(organizations, eq(membershipRequests.organizationId, organizations.id))
      .where(and(
        eq(membershipRequests.userId, athleteUserId),
        eq(membershipRequests.status, 'pending'),
        or(isNull(membershipRequests.expiresAt), gt(membershipRequests.expiresAt, new Date())),
        eq(organizations.isActive, true),
        isNull(organizations.deletedAt),
        // Consent changes nothing for an organization the child already belongs to
        notExists(executor.select({ id: userOrganizations.id }).from(userOrganizations).where(and(
          eq(userOrganizations.userId, athleteUserId),
          eq(userOrganizations.organizationId, organizations.id),
        ))),
      ))
      .orderBy(membershipRequests.createdAt, membershipRequests.id);
  }

  /**
   * Verify a consent token from a parent's email link.
   *
   * Uses timing-safe hash lookup to prevent token enumeration attacks:
   * - Valid token → 200 with consent details
   * - Expired token → 410 Gone
   * - Already used → 400
   * - Not found → 404 (same timing as wrong-hash case)
   */
  async verifyConsentToken(rawToken: string): Promise<VerifyTokenResult> {
    try {
      const tokenHash = this.hashToken(rawToken);

      const [consent] = await db.select()
        .from(parentalConsents)
        .where(eq(parentalConsents.tokenHash, tokenHash))
        .limit(1);

      if (!consent) {
        // Constant-time response — don't reveal whether hash was in DB
        return { valid: false, error: 'Invalid or expired consent link.', statusCode: 404 };
      }

      if (consent.confirmedAt || consent.revokedAt) {
        return { valid: false, error: 'This consent link has already been used.', statusCode: 400 };
      }

      if (new Date() > consent.expiresAt) {
        // Mark as expired in DB
        await db.update(parentalConsents)
          .set({ status: 'expired' as ConsentStatus })
          .where(eq(parentalConsents.id, consent.id));
        return { valid: false, error: 'This consent link has expired.', statusCode: 410 };
      }

      if (consent.status !== 'pending') {
        return { valid: false, error: 'This consent link is no longer valid.', statusCode: 400 };
      }

      return { valid: true, consent };
    } catch (error) {
      console.error('[COPPA] verifyConsentToken failed:', error);
      return { valid: false, error: 'Failed to verify consent link.', statusCode: 500 };
    }
  }

  /**
   * Verify that a raw consent token belongs to a *confirmed* consent record.
   *
   * Unlike verifyConsentToken() (which only accepts pending tokens), this method
   * is designed for post-confirmation flows (e.g. deletion requests) where the
   * parent already completed the consent step and the token is expected to be
   * in a 'confirmed' state.  Returns a typed result — callers should not parse
   * error message strings to determine the outcome.
   */
  async verifyConfirmedToken(rawToken: string): Promise<VerifyConfirmedTokenResult> {
    try {
      const tokenHash = this.hashToken(rawToken);

      const [consent] = await db.select()
        .from(parentalConsents)
        .where(eq(parentalConsents.tokenHash, tokenHash))
        .limit(1);

      if (!consent) {
        return { confirmed: false, reason: 'not_found' };
      }

      // Confirmed consents are valid regardless of token expiry —
      // COPPA Section 312.6 requires parents can exercise data rights at any time.
      // Token expiry only applies to unconsumed (pending) consent flows.
      if (consent.status === 'confirmed') {
        return { confirmed: true, consent: consent as ParentalConsent };
      }

      if (consent.status === 'expired') {
        return { confirmed: false, reason: 'expired' };
      }

      if (consent.status === 'revoked') {
        // Revoked (active parent denial) is legally distinct from expired (timeout)
        return { confirmed: false, reason: 'revoked' };
      }

      // For pending consents, check actual expiry even if cleanup job hasn't run
      if (consent.expiresAt && new Date() > consent.expiresAt) {
        return { confirmed: false, reason: 'expired' };
      }

      // Token exists but consent was never completed
      return { confirmed: false, reason: 'pending' };
    } catch (error) {
      console.error('[COPPA] verifyConfirmedToken failed:', error);
      return { confirmed: false, reason: 'error' };
    }
  }

  /**
   * Confirm parental consent (parent clicks "Grant Permission").
   *
   * Uses an atomic update to prevent token replay:
   * 1. Update consent record status + confirmedAt in single write
   * 2. Update user coppaStatus → 'consented'
   * 3. Send confirmation email to athlete
   * 4. Write audit log
   */
  async confirmConsent(params: ConfirmConsentParams): Promise<ConfirmConsentResult> {
    const { consentId, aiConsentGranted, shownJoinRequests, ip, userAgent } = params;

    try {
      // Atomically confirm consent AND update the user's coppaStatus.
      // Without a transaction, a crash between these two writes would leave
      // the consent as 'confirmed' but the user stuck in 'pending_consent',
      // permanently blocking their login with no recovery path.
      let updatedConsent: typeof parentalConsents.$inferSelect | undefined;

      try {
        const result = await db.transaction(async (tx) => {
          const [consent] = await tx.update(parentalConsents)
            .set({
              status: 'confirmed' as ConsentStatus,
              aiConsentGranted,
              confirmedAt: new Date(),
              confirmedIp: ip ?? null,
              confirmedUserAgent: userAgent ?? null,
            })
            .where(and(
              eq(parentalConsents.id, consentId),
              eq(parentalConsents.status, 'pending'),
            ))
            .returning();

          if (!consent) {
            throw new Error('CONSENT_REPLAY');
          }

          // The parent consents to what the page showed. Throwing rolls back, so the token stays usable.
          if (shownJoinRequests) {
            const current = await this.getPendingJoinRequests(consent.athleteUserId, tx);
            if (!isDeepStrictEqual(shownJoinRequests, current)) {
              throw new Error('REQUEST_CHANGED');
            }
          }

          // Mark email as verified when consent is confirmed — the parent's
          // email-link verification of the VPC token is equivalent to email
          // ownership proof for the athlete's account. Under-13 athletes can't
          // log in to trigger resend-verification, so we set it here. It proves the
          // parent's mailbox, not the athlete's, so no child links come with it (null).
          await tx.update(users)
            .set({
              coppaStatus: 'consented',
              coppaConsentConfirmedAt: new Date(),
            })
            .where(eq(users.id, consent.athleteUserId));
          await this.storage.markEmailVerified(consent.athleteUserId, null, tx);

          // Staff see a join request only from now on, so give them the full 30 days to decide
          await tx.update(membershipRequests)
            .set({ expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000) })
            .where(and(
              eq(membershipRequests.userId, consent.athleteUserId),
              eq(membershipRequests.status, 'pending'),
              gt(membershipRequests.expiresAt, new Date()),
            ));

          return consent;
        });
        updatedConsent = result;
      } catch (txError) {
        if (txError instanceof Error && txError.message === 'REQUEST_CHANGED') {
          return { success: false, error: 'The request changed. Reload the page and review it again.', statusCode: 409 };
        }
        if (txError instanceof Error && txError.message === 'CONSENT_REPLAY') {
          await this.writeCoppaAudit({
            action: COPPA_ACTIONS.TOKEN_REPLAY_ATTEMPT,
            consentId,
            ip,
            userAgent,
            details: { attemptedAction: 'confirm' },
          });
          return { success: false, error: 'Consent token already used or expired.' };
        }
        throw txError;
      }

      // A join-code request may have been waiting on this consent (the account is now consented and its email
      // verified). Failure here must not undo the confirmation; a coach can still approve the request.
      try {
        await this.storage.approvePendingAutoJoinRequests(updatedConsent.athleteUserId);
      } catch (joinErr) {
        console.error(`[COPPA] Auto-join after consent failed for consent ${consentId}:`, joinErr);
      }

      // Post-transaction steps — must not cause the operation to report failure
      try {
        await this.writeCoppaAudit({
          action: COPPA_ACTIONS.CONSENT_CONFIRMED,
          athleteUserId: updatedConsent.athleteUserId,
          consentId,
          actorEmail: updatedConsent.parentEmail,
          ip,
          userAgent,
          details: { aiConsentGranted, joinRequests: shownJoinRequests },
        });
      } catch (auditErr) {
        console.error(`[COPPA] Audit log write failed for confirmConsent (${consentId}):`, auditErr);
      }

      try {
        const athlete = await this.storage.getUser(updatedConsent.athleteUserId);
        if (athlete) {
          await this.emailService.sendConsentConfirmedNotification(
            athlete.emails?.[0] ?? '',
            { athleteName: `${athlete.firstName} ${athlete.lastName}` },
          );
        }
      } catch (emailErr) {
        console.error(`[COPPA] Confirmation email failed for consent ${consentId}:`, emailErr);
      }

      return { success: true };
    } catch (error) {
      console.error('[COPPA] confirmConsent failed:', error);
      return {
        success: false,
        error: 'Failed to confirm consent',
      };
    }
  }

  /**
   * Deny parental consent (parent clicks "Deny").
   * User record is NOT deleted — coppaStatus is set to 'consent_revoked'.
   */
  async denyConsent(consentId: string, ip?: string, userAgent?: string): Promise<ConfirmConsentResult> {
    try {
      // Atomically deny consent, revoke user access, and deactivate parent links.
      // All three updates must be in a single transaction — if the process crashes
      // after updating the consent but before updating the user, the athlete is
      // permanently login-blocked with no recovery path.
      let updatedConsent: typeof parentalConsents.$inferSelect | undefined;

      try {
        const result = await db.transaction(async (tx) => {
          const [consent] = await tx.update(parentalConsents)
            .set({
              status: 'revoked' as ConsentStatus,
              revokedAt: new Date(),
              confirmedIp: ip ?? null,
              confirmedUserAgent: userAgent ?? null,
            })
            .where(and(
              eq(parentalConsents.id, consentId),
              eq(parentalConsents.status, 'pending'),
            ))
            .returning();

          if (!consent) {
            throw new Error('CONSENT_REPLAY');
          }

          await tx.update(users)
            .set({ coppaStatus: 'consent_revoked' })
            .where(eq(users.id, consent.athleteUserId));

          // A later consent must not join the child through a request made before this refusal
          await tx.update(membershipRequests)
            .set({ status: 'cancelled' })
            .where(and(eq(membershipRequests.userId, consent.athleteUserId), eq(membershipRequests.status, 'pending')));
          await restrictPublicLinks(tx, consent.athleteUserId);

          await tx.update(parentAthleteLinks)
            .set({ isActive: false })
            .where(and(
              eq(parentAthleteLinks.athleteUserId, consent.athleteUserId),
              eq(parentAthleteLinks.isActive, true),
            ));
          await endFutureBookings(tx, consent.athleteUserId, 'consent_revoked'); // AM-FEAT-038, B5

          return consent;
        });
        updatedConsent = result;
      } catch (txError) {
        if (txError instanceof Error && txError.message === 'CONSENT_REPLAY') {
          await this.writeCoppaAudit({
            action: COPPA_ACTIONS.TOKEN_REPLAY_ATTEMPT,
            consentId,
            ip,
            userAgent,
            details: { attemptedAction: 'deny' },
          });
          return { success: false, error: 'Consent token already used or expired.' };
        }
        throw txError;
      }

      // Post-transaction audit — must not cause the operation to report failure
      try {
        await this.writeCoppaAudit({
          action: COPPA_ACTIONS.CONSENT_DENIED,
          athleteUserId: updatedConsent.athleteUserId,
          consentId,
          actorEmail: updatedConsent.parentEmail,
          ip,
          userAgent,
          details: {},
        });
      } catch (auditErr) {
        console.error(`[COPPA] Audit log write failed for denyConsent (${consentId}):`, auditErr);
      }

      return { success: true };
    } catch (error) {
      console.error('[COPPA] denyConsent failed:', error);
      return {
        success: false,
        error: 'Failed to deny consent',
      };
    }
  }

  /**
   * Revoke consent for an athlete (called by org admin or site admin, or parent).
   * revokeAiOnly=true revokes only AI consent while keeping account active.
   */
  async revokeConsent(
    athleteUserId: string,
    revokeAiOnly: boolean,
    actorId: string,
    ip?: string,
    impersonatedBy?: string,
  ): Promise<ConfirmConsentResult> {
    try {
      if (revokeAiOnly) {
        // Wrap AI consent revocation + audit in a transaction so the compliance
        // record is guaranteed to exist if the consent change succeeds.
        let revokedAi = false;
        await db.transaction(async (tx) => {
          // Waits for a merge of this athlete, so that the update also sees the consents that it moved in
          await lockConsents(tx, [athleteUserId]);
          const updated = await tx.update(parentalConsents)
            .set({ aiConsentGranted: false })
            .where(and(
              eq(parentalConsents.athleteUserId, athleteUserId),
              eq(parentalConsents.status, 'confirmed'),
            ))
            .returning({ id: parentalConsents.id });

          if (updated.length === 0) {
            return; // no-op, handled below
          }
          revokedAi = true;

          await this.writeCoppaAudit({
            action: COPPA_ACTIONS.AI_CONSENT_DENIED,
            athleteUserId,
            actorUserId: actorId,
            ip,
            details: { revokeAiOnly: true, impersonatedBy },
          });
        });

        if (!revokedAi) {
          return { success: false, error: 'No active consent found to revoke' };
        }
      } else {
        // Full consent revocation — atomically revoke consent, user access,
        // and parent links in a single transaction. Without this, a window
        // exists where consent is revoked but the user still has active access.
        let revokedCount = 0;
        await db.transaction(async (tx) => {
          await lockConsents(tx, [athleteUserId]); // as above
          const updated = await tx.update(parentalConsents)
            .set({ status: 'revoked' as ConsentStatus, revokedAt: new Date() })
            .where(and(
              eq(parentalConsents.athleteUserId, athleteUserId),
              eq(parentalConsents.status, 'confirmed'),
            ))
            .returning({ id: parentalConsents.id });

          revokedCount = updated.length;
          if (revokedCount === 0) return; // no-op; checked after transaction

          await tx.update(users)
            .set({ coppaStatus: 'consent_revoked' })
            .where(eq(users.id, athleteUserId));

          // End live sessions so the revocation takes effect immediately.
          await deleteUserSessions(athleteUserId, tx);
          await restrictPublicLinks(tx, athleteUserId);

          // A later consent must not join the child through a request made before this refusal
          await tx.update(membershipRequests)
            .set({ status: 'cancelled' })
            .where(and(eq(membershipRequests.userId, athleteUserId), eq(membershipRequests.status, 'pending')));

          await tx.update(parentAthleteLinks)
            .set({ isActive: false })
            .where(and(
              eq(parentAthleteLinks.athleteUserId, athleteUserId),
              eq(parentAthleteLinks.isActive, true),
            ));
          await endFutureBookings(tx, athleteUserId, 'consent_revoked'); // AM-FEAT-038, B5
        });

        if (revokedCount === 0) {
          return { success: false, error: 'No active consent found to revoke' };
        }

        await this.writeCoppaAudit({
          action: COPPA_ACTIONS.CONSENT_REVOKED,
          athleteUserId,
          actorUserId: actorId,
          ip,
          details: { revokeAiOnly: false, impersonatedBy },
        });
      }

      return { success: true };
    } catch (error) {
      console.error('[COPPA] revokeConsent failed:', error);
      return {
        success: false,
        error: 'Failed to revoke consent',
      };
    }
  }

  /**
   * The AI access rule, written once. Returns the athletes that CANNOT use AI insights (fail closed):
   * - missing id → 'not_found'
   * - coppaStatus 'not_applicable' (the default for coach-created athletes): a valid birth date decides (13+ allowed,
   *   under 13 → 'consent_required'); with no valid date, allowed only if the birth year proves 13+ even in the worst
   *   case, otherwise 'age_unknown'
   * - any other status: needs 'consented' plus the NEWEST confirmed consent row with aiConsentGranted === true,
   *   else 'consent_required' (a parent's explicit refusal wins, teens included)
   * Two queries total, however many athletes.
   */
  async getAthletesBlockedFromAI(athleteIds: string[]): Promise<BlockedFromAI[]> {
    const ids = [...new Set(athleteIds)];
    if (ids.length === 0) return [];

    const rows = await db.select({
      id: users.id, name: users.fullName, birthDate: users.birthDate, birthYear: users.birthYear, coppaStatus: users.coppaStatus,
    }).from(users).where(inArray(users.id, ids));
    const byId = new Map(rows.map(r => [r.id, r]));

    // Newest confirmed consent row decides (a later refusal or grant supersedes an earlier one)
    const consentedIds = rows.filter(r => r.coppaStatus === 'consented').map(r => r.id);
    const aiGranted = new Set<string>();
    if (consentedIds.length > 0) {
      const confirmed = await db.select({ athleteUserId: parentalConsents.athleteUserId, aiConsentGranted: parentalConsents.aiConsentGranted })
        .from(parentalConsents)
        .where(and(inArray(parentalConsents.athleteUserId, consentedIds), eq(parentalConsents.status, 'confirmed')))
        .orderBy(NEWEST_CONSENT_FIRST);
      const seen = new Set<string>();
      for (const c of confirmed) {
        if (seen.has(c.athleteUserId)) continue;
        seen.add(c.athleteUserId);
        if (c.aiConsentGranted === true) aiGranted.add(c.athleteUserId);
      }
    }

    const blocked: BlockedFromAI[] = [];
    for (const id of ids) {
      const u = byId.get(id);
      if (!u) {
        blocked.push({ id, name: 'Unknown athlete', reason: 'not_found' });
      } else if (u.coppaStatus === 'not_applicable') {
        if (u.birthDate != null && !isUnderAgeOrUnknownDob(u.birthDate, 0)) {
          // A real, past birth date decides: 13+ is allowed, under 13 needs parental consent
          if (isUnderAgeOrUnknownDob(u.birthDate, COPPA_AGE_THRESHOLD)) blocked.push({ id, name: u.name, reason: 'consent_required' });
        } else if (u.birthDate != null) {
          blocked.push({ id, name: u.name, reason: 'age_unknown' }); // a bad stored date is never overridden by the year
        } else if (!birthYearProvesAge(u.birthYear, COPPA_AGE_THRESHOLD)) {
          // No date and no birth year that proves 13+ even in the worst case
          blocked.push({ id, name: u.name, reason: 'age_unknown' });
        }
      } else if (!aiGranted.has(id)) {
        blocked.push({ id, name: u.name, reason: 'consent_required' });
      }
    }
    return blocked;
  }

  /** Whether one athlete can use AI coaching insights (see getAthletesBlockedFromAI). */
  async canAccessAI(athleteUserId: string): Promise<boolean> {
    return (await this.getAthletesBlockedFromAI([athleteUserId])).length === 0;
  }

  /**
   * Write an immutable COPPA audit log entry.
   * retainUntil is always computed here — callers cannot override it.
   * Details are JSON-serialized and sanitized — never include raw tokens.
   */
  async writeCoppaAudit(params: AuditParams): Promise<void> {
    const retainUntil = getAuditRetentionDate();

    const detailsJson = params.details
      ? JSON.stringify(params.details)
      : null;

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

  /**
   * Get COPPA status summary for an athlete.
   * Used by the org admin status endpoint.
   */
  async getConsentStatus(athleteUserId: string) {
    const user = await this.storage.getUser(athleteUserId);
    if (!user) return null;

    const [activeConsent] = await db.select()
      .from(parentalConsents)
      .where(eq(parentalConsents.athleteUserId, athleteUserId))
      .orderBy(sql`${parentalConsents.createdAt} DESC`)
      .limit(1);

    return {
      userId: user.id,
      coppaStatus: user.coppaStatus,
      isMinor: user.isMinor,
      parentEmail: user.parentEmail,
      coppaConsentConfirmedAt: user.coppaConsentConfirmedAt,
      activeConsent: activeConsent ? {
        id: activeConsent.id,
        status: activeConsent.status,
        aiConsentGranted: activeConsent.aiConsentGranted,
        expiresAt: activeConsent.expiresAt,
        createdAt: activeConsent.createdAt,
      } : null,
    };
  }
}

export const coppaService = new CoppaService();
