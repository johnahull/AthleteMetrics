/**
 * COPPA Data Export Service
 *
 * Implements the data export right for parents of under-13 athletes.
 * Parents can request a full data export of their child's account to review
 * what information AthleteMetrics holds about them (COPPA §312.6(a)(2)).
 *
 * Security invariants enforced here:
 * - Raw download tokens NEVER stored in DB — only SHA-256 hashes
 * - Download token is one-time use: status transitions pending→processing→ready→delivered
 * - Expired tokens (downloadExpiresAt < now) return 410 Gone
 * - Already-delivered tokens return 410 Gone (cannot re-download)
 * - The bundle covers every account of the athlete (accountCluster in athlete-identity-data.ts), and is refused when the joined accounts
 *   may be different people; checked at the request and again at the download
 * - An org admin of the athlete can ask, but never gets the link: it goes to the verified address of a parent (verifiedParentAddresses),
 *   and the other verified parents get a notice without it
 * - One parent does not get the address or contact details of the other (exportAddresses). Free text and the emergency contact are as written
 *
 * What is left out on purpose is listed in tests/integration/athlete-data-registry.test.ts.
 */

import crypto from 'crypto';
import { eq, and, inArray, isNull, or, sql } from 'drizzle-orm';
import { db } from '../db';
import { BaseService } from './base-service';
import { EmailService } from './email-service';
import {
  dataExportRequests,
  parentalConsents,
  parentAthleteLinks,
  coppaAuditLog,
} from '@shared/schema/tables/coppa';
import { users, organizations } from '@shared/schema/tables/core';
import { membershipRequests, userOrganizations } from '@shared/schema/tables/membership';
import { measurements } from '@shared/schema/tables/measurements';
import { wellnessResponses } from '@shared/schema/tables/wellness';
import { eventRegistrations } from '@shared/schema/tables/events';
import { reportSnapshots, reports, reportShares } from '@shared/schema/tables/reports';
import { athleteNotes } from '@shared/schema/tables/athlete-notes';
import { athleteFormReviews } from '@shared/schema/tables/athlete-form-reviews';
import { configuredAthlete } from './report-share-scope';
import {
  GUIDE, accountsForRequest, exportAddresses, exportAthleteIdentityData, exportDoubt, individualReportsOf, joinProblem, sameIds,
  type AthleteIdentityExport, type ExportAddresses, type ExportRequester,
} from './athlete-identity-data';
import { exportAthleteSessionData, type AthleteSessionExport } from './athlete-session-data';
import { EVAL_REPORT_TYPE } from '@shared/eval-report-config';
import { COPPA_ACTIONS, getAuditRetentionDate } from '@shared/coppa-utils';
import { appUrl } from '../utils/url-utils';
import { firstVerifiedAddress } from './verified-address';
import { linkedChildAmong } from '../permissions/parent-middleware';

// ============================================================================
// Types
// ============================================================================

export interface RequestExportParams {
  athleteUserId: string;
  requestedByEmail: string;
  consentId?: string;
  ip?: string;
  userAgent?: string;
  actorUserId?: string;
  /** Set only for a site admin, who may see and confirm the accounts of the athlete */
  siteAdmin?: { accountIds?: string[] };
}

export interface RequestExportResult {
  success: boolean;
  exportRequestId?: string;
  /** An org admin asked, so the link went to a parent and not to them */
  sentToParent?: boolean;
  error?: string;
  statusCode?: number;
}

export interface DownloadExportResult {
  success: boolean;
  bundle?: ExportBundle;
  error?: string;
  /** HTTP status code to return */
  statusCode?: number;
}

const exportAccount = (account: typeof users.$inferSelect, { show, showUsername }: ExportAddresses) => ({
  id: account.id,
  username: showUsername(account.username),
  firstName: account.firstName,
  lastName: account.lastName,
  fullName: account.fullName,
  emails: account.emails.map(show),
  oauthEmail: show(account.oauthEmail),
  birthDate: account.birthDate,
  birthYear: account.birthYear,
  graduationYear: account.graduationYear,
  school: account.school,
  phoneNumbers: account.phoneNumbers,
  sports: account.sports,
  positions: account.positions,
  height: account.height,
  weight: account.weight,
  gender: account.gender,
  coppaStatus: account.coppaStatus,
  isMinor: account.isMinor,
  parentEmail: show(account.parentEmail),
  createdAt: account.createdAt,
});

// mediaUrl is never exported (see the column)
const measurementColumns = {
  id: measurements.id,
  organizationId: measurements.organizationId,
  metric: measurements.metric,
  value: measurements.value,
  units: measurements.units,
  date: measurements.date,
  age: measurements.age,
  flyInDistance: measurements.flyInDistance,
  auxiliaryValue: measurements.auxiliaryValue,
  notes: measurements.notes,
  season: measurements.season,
  teamNameSnapshot: measurements.teamNameSnapshot,
  eventNameSnapshot: measurements.eventNameSnapshot,
  eventDateSnapshot: measurements.eventDateSnapshot,
  isVerified: measurements.isVerified,
  isCalculated: measurements.isCalculated,
  calculationMetadata: measurements.calculationMetadata,
  importSource: measurements.importSource,
  createdAt: measurements.createdAt,
};

export interface ExportBundle extends AthleteIdentityExport {
  exportedAt: string;
  /** The account that the request was made for */
  athlete: ReturnType<typeof exportAccount>;
  /** Accounts that were joined with it. The rows below are of all of them. */
  otherAccounts: ReturnType<typeof exportAccount>[];
  measurements: Pick<typeof measurements.$inferSelect, keyof typeof measurementColumns>[];
  wellnessResponses: Array<{
    id: string;
    date: string;
    submittedAt: Date;
    teamNameSnapshot: string | null;
  }>;
  eventParticipations: Array<{
    id: string;
    eventId: string;
    status: string;
    requestedAt: Date;
    userFullNameSnapshot: string;
    organizationNameSnapshot: string | null;
    registrationNumber: number | null;
    discoveryMethod: string | null;
    approvedAt: Date | null;
    declinedAt: Date | null;
    declineReason: string | null;
    checkedInAt: Date | null;
    completedAt: Date | null;
    athleteNotes: string | null;
    adminNotes: string | null;
  }>;
  /** Reports shared with the athlete */
  reportShares: Array<{
    id: string;
    reportId: string;
    organizationId: string;
    /** null for an older report about several athletes: it can name the others */
    reportName: string | null;
    reportType: string;
    message: string | null;
    viewedAt: Date | null;
    dismissedAt: Date | null;
    createdAt: Date;
  }>;
  reportSnapshots: Array<{
    id: string;
    reportId: string;
    createdAt: Date;
    expiresAt: Date;
    containsMinorData: boolean;
    publicAccessRestricted: boolean;
  }>;
  /** Saved eval reports for this athlete (config includes the frozen model) */
  evalReports: Array<{
    id: string;
    organizationId: string;
    name: string;
    createdAt: Date;
    config: unknown;
  }>;
  /** Coach-authored notes on this athlete's individual reports (about the child; not shown to athletes in-app) */
  coachNotes: Array<{
    reportId: string;
    organizationId: string;
    reportName: string;
    coachNotes: unknown;
    /** Coach edits of the result notes (AM-FEAT-033); these are shown to the family on the report */
    resultNotes: unknown;
  }>;
  /** Coaching notes about this athlete, every organization (coach-authored data about the child; not shown to athletes in-app) */
  athleteNotes: Array<{
    id: string;
    organizationId: string;
    authorId: string | null;
    eventId: string | null;
    category: string | null;
    flagged: boolean;
    observedOn: string;
    body: string;
    createdAt: Date;
    updatedAt: Date;
  }>;
  /**
   * Sprint form reviews (YouTube links and kinogram images) about this athlete, every organization. The image itself is
   * not in this JSON: imageFile names it, and support sends it on request (docs/FORM_REVIEWS.md).
   */
  formReviews: Array<{
    id: string;
    organizationId: string;
    authorId: string | null;
    eventId: string | null;
    videoUrl: string | null;
    hasImage: boolean;
    imageFile: string | null;
    title: string;
    sprintPhase: string | null;
    cue: string | null;
    drill: string | null;
    summary: string | null;
    mediaReleaseConfirmed: boolean;
    reviewedOn: string;
    source: string;
    sessionDate: string | null;
    runId: string | null;
    includeOnReports: boolean;
    createdAt: Date;
    updatedAt: Date;
  }>;
  /** Session bookings, attendance, programs, pause, emergency contact and waivers, every organization (AM-FEAT-038) */
  sessionData: AthleteSessionExport;
  /** Requests to join an organization (also those still waiting on parental consent) */
  membershipRequests: Array<{
    id: string;
    organizationId: string;
    organizationName: string;
    status: string;
    discoveryMethod: string | null;
    rejectionReason: string | null;
    createdAt: Date;
    processedAt: Date | null;
    expiresAt: Date | null;
  }>;
}

// ============================================================================
// 7-day download expiry for export tokens
// ============================================================================

const EXPORT_TOKEN_EXPIRY_DAYS = 7;

function getExportTokenExpiry(): Date {
  const expiry = new Date();
  expiry.setDate(expiry.getDate() + EXPORT_TOKEN_EXPIRY_DAYS);
  return expiry;
}

const activeUser = async (id: string) => (await db.select({ id: users.id, isSiteAdmin: users.isSiteAdmin }).from(users)
  .where(and(eq(users.id, id), eq(users.isActive, true), isNull(users.deletedAt))))[0];

const normal = (email: string) => email.trim().toLowerCase();

/** This account, or an account with this address, is an org admin of an organization of the athlete, whatever else it is */
const isOrgAdminOf = async (accountIds: string[], { email, userId }: { email: string; userId?: string | null }) => (await db.select({ id: users.id })
  .from(users).innerJoin(userOrganizations, eq(userOrganizations.userId, users.id))
  .where(and(
    eq(userOrganizations.role, 'org_admin'),
    inArray(userOrganizations.organizationId, db.select({ id: userOrganizations.organizationId }).from(userOrganizations).where(inArray(userOrganizations.userId, accountIds))),
    or(
      userId ? eq(users.id, userId) : undefined,
      sql`${normal(email)} IN (SELECT lower(trim(e)) FROM unnest(${users.emails} || ${users.oauthEmail}) e)`,
    ),
  )).limit(1)).length > 0;

/**
 * Where the link goes when an org admin asks: addresses of an active parent link or a confirmed consent that a parent has proven to
 * control, the one on the profile first. Not the address of an org admin of the athlete, who can enter their own as the parent's.
 * Known limit: a mailbox that an org admin controls without it being on their account cannot be told from a parent's.
 */
const verifiedParentAddresses = async (accountIds: string[]): Promise<string[]> => {
  const links = await db.select({ email: parentAthleteLinks.parentEmail, userId: parentAthleteLinks.parentUserId, isActive: parentAthleteLinks.isActive })
    .from(parentAthleteLinks).where(inArray(parentAthleteLinks.athleteUserId, accountIds)).orderBy(parentAthleteLinks.createdAt);
  const consents = await db.select({ email: parentalConsents.parentEmail }).from(parentalConsents)
    .where(and(inArray(parentalConsents.athleteUserId, accountIds), eq(parentalConsents.status, 'confirmed'))).orderBy(parentalConsents.createdAt);
  const profiles = await db.select({ email: users.parentEmail }).from(users).where(inArray(users.id, accountIds));

  const active = links.filter((link) => link.isActive).map((link) => normal(link.email));
  const ended = links.map((link) => normal(link.email)).filter((email) => !active.includes(email));
  const addresses = [...new Set([...active, ...consents.map((consent) => normal(consent.email)).filter((email) => !ended.includes(email))])];
  const onProfile = (email: string) => profiles.some((profile) => profile.email !== null && normal(profile.email) === email);

  const verified: string[] = [];
  for (const email of [...addresses.filter(onProfile), ...addresses.filter((address) => !onProfile(address))]) {
    const holders = links.filter((link) => normal(link.email) === email).map((link) => link.userId);
    const ofOrgAdmin = await Promise.all([null, ...holders].map((userId) => isOrgAdminOf(accountIds, { email, userId })));
    if (ofOrgAdmin.includes(true)) continue;
    const proofs = await Promise.all(accountIds.map((parentOf) => firstVerifiedAddress([email], { parentOf, notByAthlete: true })));
    if (proofs.some((proof) => proof !== undefined)) verified.push(email);
  }
  return verified;
};

// ============================================================================
// Service
// ============================================================================

export class CoppaExportService extends BaseService {
  private emailService = new EmailService();

  /**
   * Hash a raw token for safe DB storage.
   * The raw token lives only in memory and in the download URL — never in the DB.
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
   * Every account of the athlete, or why there can be no export. Joined accounts that may be different people are never exported;
   * those in doubt (exportDoubt) only after a site admin has named the accounts. A site admin is told which accounts it is
   * about, anybody else is not.
   */
  private async accountsToExport(athleteUserId: string | null, confirmedIds?: string[], isSiteAdmin = false) {
    const covered = await accountsForRequest(athleteUserId);
    if (covered.error !== undefined) return covered;
    const ids = covered.accounts.map((account) => account.id);
    const doubt = confirmedIds && sameIds(confirmedIds, ids) ? undefined : await exportDoubt(covered.accounts);
    const problem = joinProblem(covered.accounts)
      ?? (doubt && `The accounts ${ids.join(', ')} of this athlete ${doubt}. If they are one person, send these ids as accountIds. ${GUIDE}`);
    if (!problem) return covered;
    console.error(`[COPPA Export] Export for athlete ${athleteUserId} needs a review:`, problem);
    return { error: isSiteAdmin ? problem : 'This account needs a review before the data can be exported. Please contact support.', statusCode: 409 };
  }

  /**
   * Request a data export for a minor athlete.
   *
   * Called either by:
   * - An authenticated parent, org_admin or site_admin (actorUserId set). For an org admin the link goes to a parent.
   * - A parent using token-gated access (consentId + parentEmail verified by caller)
   *
   * Flow:
   * 1. Create export request record with status='processing'
   * 2. Build the export bundle immediately (synchronous for simplicity)
   * 3. Generate one-time download token (hash stored in DB, raw sent in email)
   * 4. Update status to 'ready', store token hash + expiry
   * 5. Send export ready notification email with download link
   * 6. Write audit log
   */
  async requestExport(params: RequestExportParams): Promise<RequestExportResult> {
    const { athleteUserId, requestedByEmail, consentId, ip, userAgent, actorUserId, siteAdmin } = params;

    try {
      // Also an account that staff deleted: its data is still there
      const covered = await this.accountsToExport(athleteUserId, siteAdmin?.accountIds, siteAdmin !== undefined);
      if (covered.error !== undefined) return { success: false, ...covered };
      const athlete = covered.accounts.find((account) => account.id === athleteUserId);

      const accountIds = covered.accounts.map((account) => account.id);
      const toParent = !siteAdmin && await isOrgAdminOf(accountIds, { email: requestedByEmail, userId: actorUserId });
      const [recipient, ...otherParents] = toParent ? await verifiedParentAddresses(accountIds) : [requestedByEmail];
      if (!recipient) {
        return {
          success: false,
          error: 'An organization admin cannot receive this export, and no other parent or guardian of this athlete has a verified email address. Nothing was sent. Please contact support: a site admin can make the request.',
          statusCode: 409,
        };
      }

      // Generate download token — raw for email, hash for DB
      const rawDownloadToken = this.generateRawToken();
      const tokenHash = this.hashToken(rawDownloadToken);
      const downloadExpiresAt = getExportTokenExpiry();

      // Create export request record
      const [exportRequest] = await db.insert(dataExportRequests).values({
        athleteUserId,
        requestedByEmail: recipient,
        consentId: consentId ?? null,
        status: 'ready',
        downloadToken: tokenHash,
        downloadExpiresAt,
        processedAt: new Date(),
      }).returning({ id: dataExportRequests.id });

      // Write audit log
      await this.writeCoppaAudit({
        action: COPPA_ACTIONS.DATA_EXPORT_REQUESTED,
        athleteUserId,
        consentId: consentId ?? null,
        actorUserId: actorUserId ?? null,
        actorEmail: requestedByEmail,
        ip,
        userAgent,
        details: { exportRequestId: exportRequest.id, toParent, ...(siteAdmin?.accountIds && { confirmedAccountIds: siteAdmin.accountIds }) },
      });

      // Send export ready notification email with raw download token
      const baseUrl = appUrl();
      const downloadUrl = `${baseUrl}/api/coppa/data-export/download/${rawDownloadToken}`;

      const athleteName = !athlete || athlete.alreadyDeleted ? 'the athlete' : `${athlete.firstName} ${athlete.lastName}`.trim();
      await this.emailService.sendExportReadyNotification(recipient, { athleteName, downloadUrl, expiresAt: downloadExpiresAt });
      await Promise.all(otherParents.map((email) => this.emailService.sendExportNoticeToOtherParent(email, { athleteName })));

      return { success: true, exportRequestId: exportRequest.id, sentToParent: toParent };
    } catch (error) {
      console.error('[COPPA Export] requestExport failed:', error);
      return {
        success: false,
        error: 'Failed to create export request',
      };
    }
  }

  /**
   * Download a data export using the one-time download token.
   *
   * Security invariants:
   * - Token must not be expired (downloadExpiresAt >= now)
   * - Token must be in 'ready' status (not delivered or expired)
   * - After download, status is immediately set to 'delivered' (atomic update)
   * - Audit log is always written before returning data
   */
  async downloadExport(rawDownloadToken: string): Promise<DownloadExportResult> {
    try {
      const tokenHash = this.hashToken(rawDownloadToken);

      // Look up the export request by token hash
      const [exportRequest] = await db.select()
        .from(dataExportRequests)
        .where(eq(dataExportRequests.downloadToken, tokenHash))
        .limit(1);

      if (!exportRequest) {
        // Constant-time response — don't reveal whether hash was in DB
        return { success: false, error: 'Invalid or expired download link.', statusCode: 404 };
      }

      // One-time use enforcement — already delivered
      if (exportRequest.status === 'delivered' || exportRequest.deliveredAt) {
        return { success: false, error: 'This download link has already been used.', statusCode: 410 };
      }

      // Check expiry
      if (exportRequest.downloadExpiresAt && new Date() > exportRequest.downloadExpiresAt) {
        // Mark as expired
        await db.update(dataExportRequests)
          .set({ status: 'expired' })
          .where(eq(dataExportRequests.id, exportRequest.id));
        return { success: false, error: 'This download link has expired.', statusCode: 410 };
      }

      // Only 'ready' requests can be downloaded
      if (exportRequest.status !== 'ready') {
        return { success: false, error: 'Export is not ready for download.', statusCode: 400 };
      }

      // Who asked, and which accounts a site admin confirmed
      const [asked] = await db.select({ actorUserId: coppaAuditLog.actorUserId, details: coppaAuditLog.details }).from(coppaAuditLog)
        .where(and(eq(coppaAuditLog.action, COPPA_ACTIONS.DATA_EXPORT_REQUESTED), sql`strpos(${coppaAuditLog.details}, ${`"exportRequestId":"${exportRequest.id}"`}) > 0`))
        .limit(1);
      const actor = asked?.actorUserId ? await activeUser(asked.actorUserId) : undefined;
      const details: { toParent?: boolean; confirmedAccountIds?: string[] } = JSON.parse(asked?.details ?? '{}');
      const confirmedIds = actor?.isSiteAdmin ? details.confirmedAccountIds : undefined;

      // The athlete may have been deleted or merged since the request
      const covered = await this.accountsToExport(exportRequest.athleteUserId, confirmedIds);
      if (covered.error !== undefined) return { success: false, ...covered };
      const accountIds = covered.accounts.map((account) => account.id);

      // The right to the data can have ended since the request. A merge can have moved the parent link or the membership to another account.
      const recipient = { email: exportRequest.requestedByEmail, userId: details.toParent ? undefined : asked?.actorUserId };
      const mayDownload = details.toParent ? (await verifiedParentAddresses(accountIds)).includes(recipient.email)
        : actor?.isSiteAdmin || (!(await isOrgAdminOf(accountIds, recipient))
          && (recipient.userId ? actor !== undefined && (await linkedChildAmong(actor, accountIds)) !== undefined
            : !exportRequest.consentId || (await this.verifyConsentOwnership(exportRequest.consentId, recipient.email)).valid));
      if (!mayDownload) {
        return { success: false, error: 'You no longer have access to the data of this athlete.', statusCode: 403 };
      }

      // Atomically claim the token BEFORE building the bundle.
      // This prevents a race where two concurrent requests both build
      // the full PII bundle before one of them discovers it lost the race.
      const [claimed] = await db.update(dataExportRequests)
        .set({
          status: 'delivered',
          deliveredAt: new Date(),
        })
        .where(and(
          eq(dataExportRequests.id, exportRequest.id),
          eq(dataExportRequests.status, 'ready'),
        ))
        .returning({ id: dataExportRequests.id });

      if (!claimed) {
        return { success: false, error: 'This download link has already been used.', statusCode: 410 };
      }

      // Build the export bundle only after successful claim.
      // Write the audit log regardless of whether bundle build succeeds — the token
      // was consumed above, so we must record the attempt even on partial failure.
      let bundle: Awaited<ReturnType<typeof this.buildExportBundle>> | undefined;
      let buildError: Error | undefined;
      try {
        bundle = await this.buildExportBundle(exportRequest.athleteUserId!, accountIds, recipient);
      } catch (err) {
        buildError = err as Error;
        console.error('[COPPA Export] buildExportBundle failed after token claimed:', err);
      } finally {
        // Always write audit log — token is permanently consumed, COPPA requires the record
        await this.writeCoppaAudit({
          action: COPPA_ACTIONS.DATA_EXPORT_DELIVERED,
          athleteUserId: exportRequest.athleteUserId,
          consentId: exportRequest.consentId ?? null,
          actorEmail: exportRequest.requestedByEmail,
          details: {
            exportRequestId: exportRequest.id,
            accountIds,
            ...(buildError ? { error: buildError.message, buildFailed: true } : {}),
          },
        }).catch((auditErr: unknown) => {
          console.error('[COPPA Export] Failed to write audit log after delivery:', auditErr);
        });
      }

      if (buildError) {
        return { success: false, error: 'Failed to build export bundle.', statusCode: 500 };
      }

      return { success: true, bundle: bundle! };
    } catch (error) {
      console.error('[COPPA Export] downloadExport failed:', error);
      return {
        success: false,
        error: 'Failed to process download.',
        statusCode: 500,
      };
    }
  }

  /**
   * Build the complete data export bundle for an athlete: the rows of all accountIds, with the addresses of anybody but the requester
   * and the athlete withheld. Wellness responses are metadata only, not raw answers for privacy; report snapshots too.
   */
  private async buildExportBundle(athleteUserId: string, accountIds: string[] = [athleteUserId], requester?: ExportRequester): Promise<ExportBundle> {
    const accounts = await db.select().from(users).where(inArray(users.id, accountIds)); // also one that staff deleted
    const athlete = accounts.find((account) => account.id === athleteUserId);
    if (!athlete) {
      throw new Error(`Athlete not found: ${athleteUserId}`);
    }
    const addresses = await exportAddresses(accountIds, requester);

    const athleteMeasurements = await db.select(measurementColumns).from(measurements).where(inArray(measurements.userId, accountIds));

    // Collect wellness responses (metadata only — not raw answer data)
    const athleteWellness = await db.select({
      id: wellnessResponses.id,
      date: wellnessResponses.date,
      submittedAt: wellnessResponses.submittedAt,
      teamNameSnapshot: wellnessResponses.teamNameSnapshot,
    })
      .from(wellnessResponses)
      .where(inArray(wellnessResponses.userId, accountIds));

    // Collect event participations
    const athleteEvents = await db.select({
      id: eventRegistrations.id,
      eventId: eventRegistrations.eventId,
      status: eventRegistrations.status,
      requestedAt: eventRegistrations.requestedAt,
      userFullNameSnapshot: eventRegistrations.userFullNameSnapshot,
      organizationNameSnapshot: eventRegistrations.organizationNameSnapshot,
      registrationNumber: eventRegistrations.registrationNumber,
      discoveryMethod: eventRegistrations.discoveryMethod,
      approvedAt: eventRegistrations.approvedAt,
      declinedAt: eventRegistrations.declinedAt,
      declineReason: eventRegistrations.declineReason,
      checkedInAt: eventRegistrations.checkedInAt,
      completedAt: eventRegistrations.completedAt,
      athleteNotes: eventRegistrations.athleteNotes,
      adminNotes: eventRegistrations.adminNotes,
    })
      .from(eventRegistrations)
      .where(inArray(eventRegistrations.userId, accountIds));

    // Only reports explicitly shared with this athlete, never those of the athlete's organization: that would disclose
    // other children's reports. A share of a report about another athlete is left out too: its name can hold that name.
    const shares = (await db.select({
      id: reportShares.id,
      reportId: reportShares.reportId,
      organizationId: reportShares.organizationId,
      reportName: reports.name,
      reportType: reports.reportType,
      config: reports.config,
      message: reportShares.message,
      viewedAt: reportShares.viewedAt,
      dismissedAt: reportShares.dismissedAt,
      createdAt: reportShares.createdAt,
    })
      .from(reportShares)
      .innerJoin(reports, eq(reportShares.reportId, reports.id))
      .where(inArray(reportShares.athleteId, accountIds)))
      .filter(({ reportType, config }) => reportType === 'team' || accountIds.includes(configuredAthlete(config) ?? athleteUserId))
      .map(({ config, ...share }) => {
        const severalAthletes = ((config as { athleteIds?: string[] } | null)?.athleteIds?.length ?? 0) > 1;
        return { ...share, reportName: share.reportType !== 'team' && severalAthletes ? null : share.reportName };
      });

    const athleteReportSnapshots = shares.length === 0 ? [] : await db.select({
      id: reportSnapshots.id,
      reportId: reportSnapshots.reportId,
      createdAt: reportSnapshots.createdAt,
      expiresAt: reportSnapshots.expiresAt,
      containsMinorData: reportSnapshots.containsMinorData,
      publicAccessRestricted: reportSnapshots.publicAccessRestricted,
    })
      .from(reportSnapshots)
      .where(inArray(reportSnapshots.reportId, shares.map((share) => share.reportId)));

    // Eval reports name the athlete only in config.athleteId. Selected by that id alone (like every other
    // section here, not by organization), so another athlete's eval is never included.
    const athleteEvalReports = await db.select({
      id: reports.id,
      organizationId: reports.organizationId,
      name: reports.name,
      createdAt: reports.createdAt,
      config: reports.config,
    })
      .from(reports)
      .where(and(
        eq(reports.reportType, EVAL_REPORT_TYPE),
        sql`${reports.config}->>'athleteId' IN ${accountIds}`,
      ));

    const athleteCoachNotes = await db.select({
      reportId: reports.id,
      organizationId: reports.organizationId,
      reportName: reports.name,
      coachNotes: reports.coachNotes,
      resultNotes: reports.resultNotes,
    })
      .from(reports)
      .where(and(
        individualReportsOf(accountIds),
        sql`(${reports.coachNotes} IS NOT NULL OR ${reports.resultNotes} IS NOT NULL)`,
      ));

    const athleteNoteRows = await db.select({
      id: athleteNotes.id,
      organizationId: athleteNotes.organizationId,
      authorId: athleteNotes.authorId,
      eventId: athleteNotes.eventId,
      category: athleteNotes.category,
      flagged: athleteNotes.flagged,
      observedOn: athleteNotes.observedOn,
      body: athleteNotes.body,
      createdAt: athleteNotes.createdAt,
      updatedAt: athleteNotes.updatedAt,
    })
      .from(athleteNotes)
      .where(inArray(athleteNotes.athleteId, accountIds));

    const formReviewRows = await db.select({
      id: athleteFormReviews.id,
      organizationId: athleteFormReviews.organizationId,
      authorId: athleteFormReviews.authorId,
      eventId: athleteFormReviews.eventId,
      videoUrl: athleteFormReviews.videoUrl,
      hasImage: athleteFormReviews.hasImage,
      title: athleteFormReviews.title,
      sprintPhase: athleteFormReviews.sprintPhase,
      cue: athleteFormReviews.cue,
      drill: athleteFormReviews.drill,
      summary: athleteFormReviews.summary,
      mediaReleaseConfirmed: athleteFormReviews.mediaReleaseConfirmed,
      reviewedOn: athleteFormReviews.reviewedOn,
      source: athleteFormReviews.source,
      sessionDate: athleteFormReviews.sessionDate,
      runId: athleteFormReviews.runId,
      includeOnReports: athleteFormReviews.includeOnReports,
      createdAt: athleteFormReviews.createdAt,
      updatedAt: athleteFormReviews.updatedAt,
    })
      .from(athleteFormReviews)
      .where(inArray(athleteFormReviews.athleteId, accountIds));

    const membershipRequestRows = await db.select({
      id: membershipRequests.id,
      organizationId: membershipRequests.organizationId,
      organizationName: organizations.name,
      status: membershipRequests.status,
      discoveryMethod: membershipRequests.discoveryMethod,
      rejectionReason: membershipRequests.rejectionReason,
      createdAt: membershipRequests.createdAt,
      processedAt: membershipRequests.processedAt,
      expiresAt: membershipRequests.expiresAt,
    })
      .from(membershipRequests)
      .innerJoin(organizations, eq(membershipRequests.organizationId, organizations.id))
      .where(inArray(membershipRequests.userId, accountIds));

    const sessionData = await exportAthleteSessionData(accountIds);
    const { show, showWith } = addresses;

    return {
      ...await exportAthleteIdentityData(accountIds, addresses, requester),
      exportedAt: new Date().toISOString(),
      athlete: exportAccount(athlete, addresses),
      otherAccounts: accounts.filter((account) => account !== athlete).map((account) => exportAccount(account, addresses)),
      measurements: athleteMeasurements,
      wellnessResponses: athleteWellness,
      eventParticipations: athleteEvents,
      reportShares: shares,
      reportSnapshots: athleteReportSnapshots,
      evalReports: athleteEvalReports,
      coachNotes: athleteCoachNotes,
      athleteNotes: athleteNoteRows,
      formReviews: formReviewRows.map((r) => ({ ...r, imageFile: r.hasImage ? `form-review-${r.id}.jpg` : null })),
      sessionData: {
        ...sessionData,
        evaluationRequests: sessionData.evaluationRequests.map((row) => ({
          ...row,
          parentFirstName: showWith(row.contactEmail, row.parentFirstName),
          parentLastName: showWith(row.contactEmail, row.parentLastName),
          contactEmail: show(row.contactEmail),
          contactPhone: showWith(row.contactEmail, row.contactPhone),
        })),
        evaluationRefundChecks: sessionData.evaluationRefundChecks.map((row) => ({ ...row, contactEmail: show(row.contactEmail) })),
      },
      membershipRequests: membershipRequestRows,
    };
  }

  /**
   * Verify consent ownership for token-gated export requests.
   * Returns the athleteUserId if the consentId + parentEmail match.
   */
  async verifyConsentOwnership(
    consentId: string,
    parentEmail: string,
  ): Promise<{ valid: boolean; athleteUserId?: string; error?: string; reason?: 'not_found' | 'email_mismatch' | 'not_confirmed' }> {
    const [consent] = await db.select({
      id: parentalConsents.id,
      athleteUserId: parentalConsents.athleteUserId,
      parentEmail: parentalConsents.parentEmail,
      status: parentalConsents.status,
    })
      .from(parentalConsents)
      .where(eq(parentalConsents.id, consentId))
      .limit(1);

    if (!consent) {
      return { valid: false, reason: 'not_found' as const, error: 'Consent record not found.' };
    }

    if (consent.parentEmail.toLowerCase() !== parentEmail.toLowerCase()) {
      return { valid: false, reason: 'email_mismatch' as const, error: 'Email does not match consent record.' };
    }

    if (consent.status !== 'confirmed') {
      return { valid: false, reason: 'not_confirmed' as const, error: 'Consent must be confirmed to request export.' };
    }

    return { valid: true, athleteUserId: consent.athleteUserId };
  }

  /**
   * Write an immutable COPPA audit log entry.
   * Delegates to CoppaService pattern for consistency.
   */
  private async writeCoppaAudit(params: {
    action: string;
    athleteUserId?: string | null;
    consentId?: string | null;
    actorUserId?: string | null;
    actorEmail?: string | null;
    ip?: string | null;
    userAgent?: string | null;
    details?: Record<string, unknown>;
  }): Promise<void> {
    const retainUntil = getAuditRetentionDate();

    await db.insert(coppaAuditLog).values({
      action: params.action,
      athleteUserId: params.athleteUserId ?? null,
      consentId: params.consentId ?? null,
      actorUserId: params.actorUserId ?? null,
      actorEmail: params.actorEmail ?? null,
      actorIp: params.ip ?? null,
      actorUserAgent: params.userAgent ?? null,
      details: params.details ? JSON.stringify(params.details) : null,
      retainUntil,
    });
  }
}

export const coppaExportService = new CoppaExportService();
