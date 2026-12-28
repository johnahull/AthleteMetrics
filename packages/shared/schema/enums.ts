/**
 * Database Enums
 *
 * All PostgreSQL enum type definitions used across the schema.
 * Extracted from schema.ts for better organization.
 */

/**
 * Organization type enum for multi-tenant filtering
 * @see organization-type-utils.ts for utilities and constants related to organization types
 */
export const organizationTypeEnum = ['youth', 'high_school', 'college', 'club', 'private_facility', 'elite_academy'] as const;

/**
 * Metric type enum for determining if metrics are better when higher/lower or just tracked
 * - lower_is_better: Decreasing values = improvement (e.g., FLY10_TIME, DASH_40YD)
 * - higher_is_better: Increasing values = improvement (e.g., VERTICAL_JUMP, TOP_SPEED)
 * - tracking: No better/worse direction, just informational (e.g., HEIGHT, WEIGHT)
 */
export const metricTypeEnum = ['lower_is_better', 'higher_is_better', 'tracking'] as const;

/**
 * How a metric's values are entered and shown. 'duration' metrics are stored in seconds (unit 's') and
 * entered/shown as mm:ss.
 */
export const displayFormatEnum = ['decimal', 'duration'] as const;

/**
 * Sport code enum for metric sport associations
 * These codes correspond to the 'code' field in the site_sports table
 */
export const sportCodeEnum = ['SOCCER', 'BASKETBALL', 'VOLLEYBALL', 'TENNIS', 'BASEBALL', 'FOOTBALL', 'HOCKEY', 'LACROSSE'] as const;

/**
 * Membership request status enum
 */
export const membershipRequestStatusEnum = ['pending', 'approved', 'rejected', 'cancelled'] as const;

/**
 * Membership request discovery method enum
 */
export const membershipRequestDiscoveryMethodEnum = ['join_code', 'directory', 'direct_link'] as const;

/**
 * Achievement category enum
 */
export const achievementCategoryEnum = ['performance', 'consistency', 'improvement', 'goal'] as const;

/**
 * Achievement rarity enum
 */
export const achievementRarityEnum = ['common', 'rare', 'epic', 'legendary'] as const;

/**
 * Goal type enum
 */
export const goalTypeEnum = ['target_value', 'improvement_percentage', 'consistency'] as const;

/**
 * Goal status enum
 */
export const goalStatusEnum = ['active', 'achieved', 'missed', 'abandoned'] as const;

/**
 * Link status enum for global athlete linking
 */
export const linkStatusEnum = ['pending', 'confirmed', 'rejected', 'revoked'] as const;

/**
 * Link type enum for global athlete linking
 */
export const linkTypeEnum = ['auto_email', 'auto_import', 'athlete_claimed', 'org_proposed', 'admin_forced'] as const;

/**
 * Actor type enum for audit logging
 */
export const actorTypeEnum = ['athlete', 'org_admin', 'site_admin', 'system'] as const;

/**
 * Claim status enum for global athlete claims
 */
export const claimStatusEnum = ["pending", "verified", "expired", "cancelled"] as const;

/**
 * Notification type enum for categorizing push notifications
 */
export const notificationTypeEnum = [
  'wellness_survey',      // Coach sends wellness survey to athletes
  'wellness_digest',      // Daily digest of at-risk athletes for coaches
  'new_measurement',      // New performance data logged for athlete
  'team_announcement',    // Coach broadcasts to team
  'report_shared',        // Coach shares performance report with athlete
  'parent_link_request',  // Parent submits a link-a-child request for coach approval
  'form_review',          // Coach posts a sprint form review for the athlete
] as const;

/**
 * Notification delivery status enum
 */
export const notificationDeliveryStatusEnum = ['pending', 'delivered', 'failed', 'expired'] as const;

/**
 * Notification channel enum
 */
export const notificationChannelEnum = ['push', 'email'] as const;

/**
 * Event visibility enum
 */
export const eventVisibilityEnum = ['org_private', 'public', 'invite_only'] as const;

/**
 * Event status enum
 */
export const eventStatusEnum = ['draft', 'published', 'active', 'completed', 'cancelled'] as const;

/**
 * Registration mode enum
 */
export const registrationModeEnum = ['open', 'request_approval', 'invitation_only'] as const;

/**
 * Results visibility enum
 */
export const resultsVisibilityEnum = ['immediate', 'after_event', 'manual'] as const;

/**
 * Registration status enum
 */
export const registrationStatusEnum = ['pending', 'approved', 'waitlisted', 'declined', 'cancelled', 'checked_in', 'completed'] as const;

/** Registration statuses whose athletes can have measurements entered for the event */
export const EVENT_DATA_ENTRY_REGISTRATION_STATUSES = ['approved', 'checked_in', 'completed'] as const satisfies readonly (typeof registrationStatusEnum)[number][];

/**
 * Event invitation status enum
 */
export const eventInvitationStatusEnum = ['pending', 'accepted', 'declined', 'expired', 'cancelled'] as const;

/**
 * COPPA compliance status for user accounts
 * - not_applicable: User is 13+ years old, no COPPA requirements
 * - pending_consent: Under-13 user awaiting parental consent (login blocked)
 * - needs_parent_email: Under-13 user missing parent email (incomplete registration)
 * - consented: Parental consent confirmed, account fully active
 * - consent_revoked: Parent has revoked consent; login blocked
 */
export const coppaStatusEnum = ['not_applicable', 'pending_consent', 'needs_parent_email', 'consented', 'consent_revoked'] as const;

/**
 * Parental consent record status
 */
export const consentStatusEnum = ['pending', 'confirmed', 'revoked', 'expired'] as const;

/**
 * Waiver submission status enum (Jotform webhook intake)
 * - received: payload accepted and persisted, processing not yet finished
 * - processed: athlete record created/matched and waiver linked successfully
 * - failed: processing raised an error after persisting the raw payload
 */
export const waiverSubmissionStatusEnum = ['received', 'processed', 'failed'] as const;
export type WaiverSubmissionStatus = (typeof waiverSubmissionStatusEnum)[number];

/**
 * Session schedule and programs (AM-FEAT-038); each list is also a CHECK in the database (migration 0199)
 */
/** Set by the coach for an athlete without a date of birth (B10) */
export const sessionAgeGroupEnum = ['youth', 'adult'] as const;
/** Who a session or program is for: one or more of them, saved in this order */
export const sessionLevelEnum = ['middle_school', 'high_school', 'adult'] as const;
export const sessionBookingModeEnum = ['open', 'coach_assigned', 'request'] as const;
/** unconfirmed: the family has not opened the emailed link yet. From requested on, the coach answers. */
export const evaluationRequestStatusEnum = ['unconfirmed', 'invited', 'requested', 'awaiting_payment', 'awaiting_consent', 'booked', 'declined', 'expired'] as const;
export const evaluationPaymentEnum = ['paid', 'waived'] as const;
export const injuryAnswerEnum = ['yes', 'no', 'not_sure'] as const;
export const trainingSessionStatusEnum = ['draft', 'published', 'cancelled'] as const;
export const trainingProgramStatusEnum = ['draft', 'published', 'retired'] as const;
export const bookingStatusEnum = ['active', 'ended'] as const;
export const bookingEndReasonEnum = ['cancelled_by_family', 'session_cancelled', 'removed_by_coach', 'times_changed', 'left_organization', 'consent_revoked'] as const;
export const enrollmentEndReasonEnum = ['removed_by_coach', 'left_organization', 'consent_revoked'] as const;
export const bookingOverrideEnum = ['over_capacity', 'paused', 'no_parent_email', 'wrong_level'] as const;
export const sessionHistoryEntityEnum = [
  'location', 'program', 'weekly_time', 'session',
  // These name an athlete: session_history.athlete_id is required
  'enrollment', 'standing_spot', 'booking', 'athlete_settings', 'waiver',
] as const;
export const sessionActorTypeEnum = ['family', 'coach', 'email_link', 'system'] as const;

/**
 * Stripe subscription billing (AM-FEAT-039); each list is also a CHECK in the database (migration 0210)
 */
/** Stripe's own values */
export const billingSubscriptionStatusEnum = ['active', 'trialing', 'past_due', 'unpaid', 'paused', 'canceled', 'incomplete', 'incomplete_expired'] as const;
export const billingIntervalEnum = ['day', 'week', 'month', 'year'] as const;
export const billingSubscriptionSourceEnum = ['checkout', 'payment_link_or_dashboard'] as const;
export const billingOfferKindEnum = ['subscription', 'one_time'] as const;
export const billingOfferSourceEnum = ['staff', 'website'] as const;
export const billingOfferStatusEnum = ['open', 'completed', 'withdrawn'] as const;
