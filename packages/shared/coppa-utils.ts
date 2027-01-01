/**
 * COPPA Utilities
 *
 * Shared utilities for COPPA compliance logic. Mirrors the pattern of
 * legal-acceptance.ts — simple, testable, side-effect-free functions.
 *
 * LEGAL NOTE: These functions have legal implications. Age boundary
 * calculations must be exact. A child who turns 13 TODAY is NOT under 13
 * (coppaStatusEnum maps 'not_applicable' for age >= 13).
 */
import { completedYears, localYmd } from './age';

// ============================================================================
// Constants
// ============================================================================

export const COPPA_AGE_THRESHOLD = 13;

/**
 * coppaStatus values the login gate refuses (auth-routes.ts). Anything that grants access to an
 * organization on a user's behalf (auto-join, approvals) must refuse the same accounts.
 */
export const COPPA_LOGIN_BLOCKED_STATUSES = ['pending_consent', 'needs_parent_email', 'consent_revoked'] as const;

/**
 * True when an account may be added to an organization without a person approving it: an ALLOWLIST
 * (`not_applicable`, `consented`), so a status added later is denied until someone decides about it.
 */
export function coppaStatusAllowsJoining(status: string | null | undefined): boolean {
  return status === 'not_applicable' || status === 'consented';
}

/** A child's request to join an organization that waits on parental consent */
export interface ConsentJoinRequest {
  organizationName: string;
  autoApprove: boolean;
}

/** What granting consent does with a waiting join request; shown to the parent in the email and on the consent page. */
export function consentJoinEffect({ organizationName, autoApprove }: ConsentJoinRequest): string {
  return autoApprove
    ? `Granting permission adds your child to ${organizationName}.`
    : `Granting permission sends ${organizationName} a request for your child to join. The organization decides.`;
}

/** What a privacy deletion keeps, for the texts a parent reads. Not complete, so it says "for example". The email after the deletion has more detail. */
export const KEPT_AFTER_PRIVACY_DELETION = 'Some records are kept, for example parental consent records and logs of privacy requests and account activity (with IP address and browser details), signed waivers, and invitations or import previews that are not linked to the account. Videos that a coach posted on YouTube stay online.';

/** 30-day consent token expiry per FTC guidance */
export const CONSENT_TOKEN_EXPIRY_DAYS = 30;

/** COPPA audit trail must be retained for 5 years (FTC enforcement guidance) */
export const COPPA_AUDIT_RETENTION_YEARS = 5;

// ============================================================================
// Age Calculation
// ============================================================================

/**
 * Calculate the age of a person in whole years as of today.
 *
 * Uses the same comparison logic as US age-gating standards:
 * - Age is the number of completed years since birth
 * - A child who turns 13 today has age 13 (NOT under 13)
 * - Leap year handling: a Feb 29 birthday turns on 1 March in non-leap years
 *
 * @param birthDate - Date of birth as a string (YYYY-MM-DD) or Date object
 * @returns Age in whole years
 * @throws Error if birthDate is null, undefined, or in the future
 */
export function calculateAge(birthDate: string | Date): number {
  if (birthDate === null || birthDate === undefined) {
    throw new Error('birthDate is required for age calculation');
  }

  // Parse string dates as LOCAL midnight to avoid UTC timezone shifts.
  // new Date("YYYY-MM-DD") is UTC midnight, which in UTC+ timezones resolves
  // to the previous local day — incorrect for date-of-birth age calculations.
  let birth: Date;
  if (birthDate instanceof Date) {
    birth = birthDate;
  } else {
    const parts = (birthDate as string).split('-').map(Number);
    if (parts.length !== 3 || parts.some(isNaN)) {
      throw new Error(`Invalid birthDate: ${String(birthDate)}`);
    }
    birth = new Date(parts[0], parts[1] - 1, parts[2]); // local midnight
  }

  if (isNaN(birth.getTime())) {
    throw new Error(`Invalid birthDate: ${String(birthDate)}`);
  }

  const today = new Date();

  // Future dates are a data entry error — fail safe (treat as minor)
  if (birth > today) {
    throw new Error(`birthDate cannot be in the future: ${String(birthDate)}`);
  }

  return completedYears(localYmd(birth), localYmd(today));
}

/**
 * Returns true if the person is strictly under 13 years old as of today.
 *
 * LEGAL EXPOSURE: The boundary condition (exactly 13 today) must return false.
 * A person who turns 13 today has had their 13th birthday → not under 13.
 *
 * @param birthDate - Date of birth as a string (YYYY-MM-DD) or Date object
 * @returns true if under 13, false if 13 or older
 * @throws Error if birthDate is null, undefined, or in the future
 */
export function isUnder13(birthDate: string | Date): boolean {
  return calculateAge(birthDate) < COPPA_AGE_THRESHOLD;
}

/**
 * Fail-closed variant of isUnder13 for sharing guards: returns true when the person is under 13
 * OR the date of birth is missing, unparseable, implausible or in the future (anything that makes isUnder13
 * throw). Strings must be a real calendar date in YYYY-MM-DD form with year >= 1900. Uses CURRENT age. Never throws.
 */
export function isUnder13OrUnknownDob(birthDate: string | Date | null | undefined): boolean {
  return isUnderAgeOrUnknownDob(birthDate, COPPA_AGE_THRESHOLD);
}

/**
 * Fail-closed age gate: true when the person is under `age` (current age) OR the date of birth is missing or
 * invalid (same rules as isUnder13OrUnknownDob). Never throws.
 */
export function isUnderAgeOrUnknownDob(birthDate: string | Date | null | undefined, age: number): boolean {
  try {
    if (birthDate == null) return true;
    if (typeof birthDate === 'string') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(birthDate)) return true;
      const [y, m, d] = birthDate.split('-').map(Number);
      const parsed = new Date(y, m - 1, d);
      if (y < 1900 || parsed.getFullYear() !== y || parsed.getMonth() !== m - 1 || parsed.getDate() !== d) return true;
    }
    return calculateAge(birthDate) < age;
  } catch {
    return true;
  }
}

/**
 * For someone with no date of birth: true only when the birth year proves they are at least `age` in the worst case
 * (birthday on 31 December). A missing or implausible year proves nothing.
 */
export function birthYearProvesAge(birthYear: number | null | undefined, age: number): boolean {
  return birthYear != null && birthYear >= 1900 && new Date().getFullYear() - birthYear - 1 >= age;
}

/**
 * Returns true if the person was under 13 at a specific reference date.
 *
 * Used for retroactive COPPA scans where age-at-collection (e.g. account
 * creation date) matters, not current age. A user who was 12 when they
 * registered but is now 14 was still a minor at the time of data collection.
 *
 * @param birthDate - Date of birth
 * @param referenceDate - The date to calculate age against (e.g. createdAt)
 * @returns true if the person was under 13 at referenceDate
 * @throws Error if birthDate is null/undefined or referenceDate is before birthDate
 */
export function wasUnder13At(birthDate: string | Date, referenceDate: Date): boolean {
  if (birthDate === null || birthDate === undefined) {
    throw new Error('birthDate is required');
  }
  let birth: Date;
  if (birthDate instanceof Date) {
    birth = birthDate;
  } else {
    const parts = (birthDate as string).split('-').map(Number);
    if (parts.length !== 3 || parts.some(isNaN)) {
      throw new Error(`Invalid birthDate: ${String(birthDate)}`);
    }
    birth = new Date(parts[0], parts[1] - 1, parts[2]); // local midnight
  }
  if (isNaN(birth.getTime())) {
    throw new Error(`Invalid birthDate: ${String(birthDate)}`);
  }
  if (birth > referenceDate) {
    throw new Error('birthDate cannot be after referenceDate');
  }

  return completedYears(localYmd(birth), localYmd(referenceDate)) < COPPA_AGE_THRESHOLD;
}

// ============================================================================
// Token Expiry
// ============================================================================

/**
 * Calculate the consent token expiry timestamp (30 days from now).
 */
export function getConsentTokenExpiry(): Date {
  const expiry = new Date();
  expiry.setDate(expiry.getDate() + CONSENT_TOKEN_EXPIRY_DAYS);
  return expiry;
}

/**
 * Calculate the audit log retention timestamp (5 years from now).
 */
export function getAuditRetentionDate(): Date {
  const retention = new Date();
  retention.setFullYear(retention.getFullYear() + COPPA_AUDIT_RETENTION_YEARS);
  return retention;
}

// ============================================================================
// COPPA Audit Action Constants
// ============================================================================

export const COPPA_ACTIONS = {
  /** Parent consent email initiated — token created */
  CONSENT_INITIATED: 'coppa_consent_initiated',

  /** Parent confirmed consent via email link */
  CONSENT_CONFIRMED: 'coppa_consent_confirmed',

  /** Parent denied consent via email link */
  CONSENT_DENIED: 'coppa_consent_denied',

  /** Consent revoked after previously being granted */
  CONSENT_REVOKED: 'coppa_consent_revoked',

  /** AI consent separately granted */
  AI_CONSENT_GRANTED: 'coppa_ai_consent_granted',

  /** AI consent separately denied */
  AI_CONSENT_DENIED: 'coppa_ai_consent_denied',

  /** Consent token expired (30 days) */
  TOKEN_EXPIRED: 'coppa_token_expired',

  /** Parent requested re-send of consent email */
  CONSENT_EMAIL_RESENT: 'coppa_consent_email_resent',

  /** Site admin ran retroactive COPPA scan */
  RETROACTIVE_SCAN: 'coppa_retroactive_scan',

  /** Athlete login blocked due to pending consent */
  LOGIN_BLOCKED_PENDING: 'coppa_login_blocked_pending',

  /** Athlete login blocked due to revoked consent */
  LOGIN_BLOCKED_REVOKED: 'coppa_login_blocked_revoked',

  /** Token replay attempt detected (second use of already-used token) */
  TOKEN_REPLAY_ATTEMPT: 'coppa_token_replay_attempt',

  /** Parent requested data export for their child's account */
  DATA_EXPORT_REQUESTED: 'coppa_data_export_requested',

  /** Data export was downloaded (one-time token consumed) */
  DATA_EXPORT_DELIVERED: 'coppa_data_export_delivered',

  /** Parent/admin initiated data deletion request */
  DATA_DELETION_REQUESTED: 'coppa_data_deletion_requested',

  /** Site admin completed cascade data deletion for an athlete */
  DATA_DELETION_COMPLETED: 'coppa_data_deletion_completed',

  /** Data deletion request was rejected by site admin */
  DATA_DELETION_REJECTED: 'coppa_data_deletion_rejected',

  /** Public snapshot access blocked because snapshot contains minor data */
  SNAPSHOT_ACCESS_BLOCKED: 'coppa_snapshot_access_blocked',
} as const;

export type CoppaAction = typeof COPPA_ACTIONS[keyof typeof COPPA_ACTIONS];

// ============================================================================
// Under-18 (Minor) Utilities
// ============================================================================

/**
 * The age threshold below which a person is considered a minor for
 * parental-consent purposes beyond COPPA. All athletes under 18 require
 * parental involvement.
 */
export const MINOR_AGE_THRESHOLD = 18;

/**
 * Returns true if the person is strictly under 18 years old as of today.
 *
 * This extends COPPA's under-13 gate to cover all athletes who are legally
 * minors in most jurisdictions (< 18). The boundary condition is exclusive:
 * a person who turns 18 today is NOT a minor (age === 18 → false).
 *
 * @param birthDate - Date of birth as a string (YYYY-MM-DD) or Date object
 * @returns true if under 18, false if 18 or older
 * @throws Error if birthDate is null, undefined, or in the future
 */
export function isMinorAge(birthDate: Date | string): boolean {
  return calculateAge(birthDate) < MINOR_AGE_THRESHOLD;
}

/**
 * Returns true if the person is a "teen minor": age is at least 13 (past the
 * COPPA threshold) but strictly under 18.
 *
 * Teen minors are not subject to COPPA's strict data-collection rules but
 * still require parental consent under the broader under-18 minor policy.
 *
 * @param birthDate - Date of birth as a string (YYYY-MM-DD) or Date object
 * @returns true if 13 <= age < 18, false otherwise
 * @throws Error if birthDate is null, undefined, or in the future
 */
export function isTeenMinor(birthDate: Date | string): boolean {
  const age = calculateAge(birthDate);
  return age >= COPPA_AGE_THRESHOLD && age < MINOR_AGE_THRESHOLD;
}

/**
 * True when the account is flagged as a minor's, or its birth date (else a birth year that proves it) is under 18.
 * Athletes created by staff can lack the flag. An unusable birth date counts as a minor's.
 */
export function isMinorOnRecord(user: { isMinor?: boolean | null; birthDate?: string | null; birthYear?: number | null }): boolean {
  if (user.isMinor) return true;
  if (user.birthDate) return isUnderAgeOrUnknownDob(user.birthDate, MINOR_AGE_THRESHOLD);
  return user.birthYear != null && new Date().getFullYear() - user.birthYear < MINOR_AGE_THRESHOLD;
}

export const OWN_BIRTH_DATE_LOCKED_MESSAGE =
  "This account is set up as under 18, so only your coach, organization admin or support can change the birth date";

/**
 * True when a user must be refused setting their OWN birth date to `submitted` (null = clear it): a minor per the
 * birth date or birth year on file never changes it, whatever roles they hold. An unchanged value is not a change,
 * and a minor with no birth date may set it once (in the birth year on file, if there is one). With neither on file,
 * an account the server knows to be a minor's (minor flag, consent status or parent email) may only enter a real date
 * that is under 18. Every route where users write their own birth date must check this. An unusable stored date counts
 * as a minor's.
 */
export function isOwnBirthDateLocked(
  stored: {
    birthDate?: string | null;
    birthYear?: number | null;
    // Required keys, so that tsc flags a caller that leaves the evidence out
    isMinor: boolean | null;
    coppaStatus: string | null;
    parentEmail: string | null;
  },
  submitted: string | null,
): boolean {
  if (submitted === (stored.birthDate ?? null)) return false;
  if (stored.birthDate) return isUnderAgeOrUnknownDob(stored.birthDate, MINOR_AGE_THRESHOLD);
  if (stored.birthYear == null) {
    const minorOnRecord = stored.isMinor === true
      || (!!stored.coppaStatus && stored.coppaStatus !== 'not_applicable')
      || !!stored.parentEmail?.trim();
    if (!minorOnRecord || !submitted) return false;
    // "Under 0" is true only for a date that is not usable
    return isUnderAgeOrUnknownDob(submitted, 0) || !isUnderAgeOrUnknownDob(submitted, MINOR_AGE_THRESHOLD);
  }
  // With only a year, assume the birthday is still to come
  const mayBeMinor = new Date().getFullYear() - stored.birthYear - 1 < MINOR_AGE_THRESHOLD;
  return mayBeMinor && Number(submitted?.slice(0, 4)) !== stored.birthYear;
}
