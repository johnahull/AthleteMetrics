/**
 * Validation Schemas
 *
 * Zod validation schemas derived from the Drizzle table definitions in ./tables.
 * These schemas are used for runtime validation of insert/update operations.
 *
 * createInsertSchema() accepts every column of its table, so a new column becomes accepted
 * API input unless it is omitted here. __tests__/schema-accepted-keys.test.ts pins the accepted keys.
 */
import { createInsertSchema } from "drizzle-zod";
import "../zod-config";
import { z } from "zod";
import { PASSWORD_REQUIREMENTS, PASSWORD_REGEX } from "../password-requirements";
import { validateUsername } from "../username-validation";
import { isSafePublicUrl } from "../url-safety";
import { aiPromptOverridesSchema } from "../ai-prompt-overrides";
import { metricMeaningSchema } from "../metric-meaning";
import { RUN_DETAILS } from "../report-charts";
import { AI_MODELS } from "./constants";
import {
  organizationTypeEnum,
  metricTypeEnum,
  displayFormatEnum,
  goalTypeEnum,
  goalStatusEnum,
  membershipRequestStatusEnum,
  membershipRequestDiscoveryMethodEnum,
  eventVisibilityEnum,
  registrationModeEnum,
  eventStatusEnum,
  resultsVisibilityEnum,
  registrationStatusEnum,
  eventInvitationStatusEnum,
} from "./enums";
import {
  organizations,
  teams,
  users,
  athleteProfiles,
  userOrganizations,
  userTeams,
  invitations,
  measurements,
  siteMetrics,
  organizationMetrics,
  siteSports,
  sitePositions,
  siteBenchmarks,
  customBenchmarks,
  organizationBenchmarks,
  reports,
  reportSnapshots,
  reportBenchmarks,
  siteSettings,
  goals,
  membershipRequests,
  pushSubscriptions,
  events,
  eventRegistrations,
  eventInvitations,
  eventMetrics,
  auditLogs,
  emailVerificationTokens,
} from "./tables";

// Insert schemas
export const insertOrganizationSchema = createInsertSchema(organizations).omit({
  id: true,
  createdAt: true,
  isActive: true, // Managed by system
  deletedAt: true, // Managed by system
  // Not accepted on create
  sprintFvEnabled: true,
  customMetricsEnabled: true,
  aiPromptContext: true,
  aiStyleExample: true,
  aiPromptOverrides: true,
  brandLogoUrl: true,
  brandPrimaryColor: true,
  brandSecondaryColor: true,
  brandTagline: true,
  mcpEnabled: true,
  mcpNoticeAcceptedBy: true,
  mcpNoticeAcceptedAt: true,
  coppaEnabled: true,
  coppaContactEmail: true,
}).extend({
  orgType: z.enum(organizationTypeEnum).default('club'),
});

// Organization status update schema
export const updateOrganizationStatusSchema = z.object({
  isActive: z.boolean(),
});

// Organization general update schema — used by the site-admin PATCH /api/organizations/:id
// route (via organizationService.updateOrganization). The org-admin route
// PATCH /api/organizations/:id/org-settings uses its own manual validation because it
// exposes a different, more restricted set of fields.
export const updateOrganizationSchema = z.object({
  name: z.string().min(1, "Organization name is required").max(200, "Organization name must be 200 characters or less").optional(),
  description: z.string().max(1000, "Description must be 1000 characters or less").optional().nullable(),
  location: z.string().max(200, "Location must be 200 characters or less").optional().nullable(),
  orgType: z.enum(organizationTypeEnum).optional(),
  isActive: z.boolean().optional(),
  benchmarksEnabled: z.boolean().optional(),
  allowCustomBenchmarks: z.boolean().optional(),
  aiEnabledBySiteAdmin: z.boolean().optional(), // Only site admin can set this
  aiEnabled: z.boolean().optional(), // Org admin can set this
  wellnessEnabled: z.boolean().optional(), // Org admin can set this (only effective when site wellness enabled)
  eventsEnabled: z.boolean().optional(), // Org admin can enable/disable events module
  customMetricsEnabled: z.boolean().optional(), // Site admin only - enable/disable custom metrics feature
  // aiPromptContext is validated manually in the org-admin PATCH /org-settings route handler
  // and is not part of the site-admin updateOrganizationSchema
  // z.preprocess normalizes empty strings to null so clearing a field in the form
  // doesn't trigger a "must be valid URL/hex" error and stores null in the DB consistently.
  brandLogoUrl: z.preprocess(val => val === '' ? null : val, z.string().url("Must be a valid URL").max(2000).refine(u => isSafePublicUrl(u), "Logo URL must be a public HTTPS URL").nullable()).optional(),
  brandPrimaryColor: z.preprocess(val => val === '' ? null : val, z.string().regex(/^#[0-9a-fA-F]{6}$/, "Must be a valid hex color (e.g. #1a365d)").nullable()).optional(),
  brandSecondaryColor: z.preprocess(val => val === '' ? null : val, z.string().regex(/^#[0-9a-fA-F]{6}$/, "Must be a valid hex color (e.g. #1a365d)").nullable()).optional(),
  brandTagline: z.preprocess(val => val === '' ? null : val, z.string().max(200, "Tagline must be 200 characters or less").nullable()).optional(),
  sprintFvEnabled: z.boolean().optional(), // Org admin can set this (only effective when site sprint F-V enabled)
  coppaEnabled: z.boolean().optional(), // Site admin only - enables COPPA minor-athlete flow
  coppaContactEmail: z.string().email("COPPA contact email must be a valid email address").max(255).optional().nullable(),
}).refine(
  (data) => {
    // If allowCustomBenchmarks is being set to true, benchmarksEnabled must also be true
    if (data.allowCustomBenchmarks === true && data.benchmarksEnabled === false) {
      return false;
    }
    return true;
  },
  {
    message: "Custom benchmarks can only be enabled when benchmarks feature is enabled",
    path: ["allowCustomBenchmarks"],
  }
);

// Organization deletion validation schema
export const deleteOrganizationSchema = z.object({
  confirmationName: z.string().min(1, "Organization name confirmation is required"),
});

export const insertTeamSchema = createInsertSchema(teams).omit({
  id: true,
  createdAt: true,
  archivedAt: true, // Managed by system
  isArchived: true, // Managed by system
}).extend({
  name: z.string().trim().min(1, "Team name is required"),
  organizationId: z.string().optional(), // Made optional for client-side, server will provide it
  season: z.string().trim().optional(),
  notes: z.string().trim().optional(),
  level: z.enum(['Club', 'HS', 'College']).optional(),
  sport: z.string().trim().optional(), // "Soccer", "Basketball", etc.
});

export const insertUserSchema = createInsertSchema(users).omit({
  id: true,
  createdAt: true,
  fullName: true,
  birthYear: true, // birthYear is computed from birthDate, so exclude from input
}).extend({
  username: z.string().refine((username) => {
    const result = validateUsername(username);
    return result.valid;
  }, {
    error: (iss) => validateUsername(String(iss.input)).errors[0] || "Invalid username",
  }),
  emails: z.array(z.string().email("Invalid email format")).min(1, "At least one email is required"),
  password: z.string()
    .min(PASSWORD_REQUIREMENTS.minLength, `Password must be at least ${PASSWORD_REQUIREMENTS.minLength} characters`)
    .regex(PASSWORD_REGEX.lowercase, "Password must contain at least one lowercase letter")
    .regex(PASSWORD_REGEX.uppercase, "Password must contain at least one uppercase letter")
    .regex(PASSWORD_REGEX.number, "Password must contain at least one number")
    .regex(PASSWORD_REGEX.specialChar, "Password must contain at least one special character"),
  firstName: z.string().min(1, "First name is required"),
  lastName: z.string().min(1, "Last name is required"),
  role: z.enum(["site_admin", "org_admin", "coach", "athlete", "parent"]).default("athlete"),
  isSiteAdmin: z.boolean().default(false).optional(),
  birthDate: z.string().optional().refine((date) => {
    if (!date) return true;
    const d = new Date(date);
    return !isNaN(d.getTime()) && d <= new Date();
  }, "Invalid birth date or future date"),
  teamIds: z.array(z.string().min(1, "Team ID required")).optional(),
  // Sports and positions are now dynamic - stored as codes from site_sports and site_positions tables
  sports: z.array(z.string().min(1, "Sport code required")).optional(),
  positions: z.array(z.string().min(1, "Position code required")).optional(),
  phoneNumbers: z.array(z.string().min(1, "Phone number cannot be empty")).optional(),
  gender: z.enum(["Male", "Female", "Not Specified"]).optional(),
  // Onboarding tracking - defaults to false for new users
  hasCompletedOnboarding: z.boolean().optional(),
  // COPPA compliance fields
  coppaStatus: z.enum(['not_applicable', 'pending_consent', 'needs_parent_email', 'consented', 'consent_revoked']).optional(),
  isMinor: z.boolean().optional(),
  parentEmail: z.string().email().optional().nullable(),
  parentConsentId: z.string().optional(),
  coppaConsentConfirmedAt: z.coerce.date().optional().nullable(),
});

// Schema for creating OAuth users (password is optional for OAuth-only accounts)
export const insertOAuthUserSchema = insertUserSchema.omit({ password: true }).extend({
  password: z.string()
    .min(PASSWORD_REQUIREMENTS.minLength, `Password must be at least ${PASSWORD_REQUIREMENTS.minLength} characters`)
    .regex(PASSWORD_REGEX.lowercase, "Password must contain at least one lowercase letter")
    .regex(PASSWORD_REGEX.uppercase, "Password must contain at least one uppercase letter")
    .regex(PASSWORD_REGEX.number, "Password must contain at least one number")
    .regex(PASSWORD_REGEX.specialChar, "Password must contain at least one special character")
    .optional(),
});

export const insertAthleteProfileSchema = createInsertSchema(athleteProfiles).omit({
  id: true,
  createdAt: true,
});

export const updateProfileSchema = z.object({
  emails: z.array(z.string().email("Invalid email format")).optional(),
  firstName: z.string().min(1, "First name is required").optional(),
  lastName: z.string().min(1, "Last name is required").optional(),
  parentEmail: z.string().email("Invalid email format").optional().nullable(),
});

export const completeProfileSchema = z.object({
  birthDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "birthDate must be in YYYY-MM-DD format").optional(),
  email: z.string().trim().toLowerCase().email("Invalid email format").max(255).optional(),
  parentEmail: z.string().trim().toLowerCase().email("Invalid email format").max(255).optional(),
  // From a /join/CODE link; a malformed code is dropped, never a reason to refuse the profile
  joinCode: z.string().max(20).optional().catch(undefined),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, "Current password is required"),
  newPassword: z.string()
    .min(PASSWORD_REQUIREMENTS.minLength, `New password must be at least ${PASSWORD_REQUIREMENTS.minLength} characters`)
    .regex(PASSWORD_REGEX.lowercase, "New password must contain at least one lowercase letter")
    .regex(PASSWORD_REGEX.uppercase, "New password must contain at least one uppercase letter")
    .regex(PASSWORD_REGEX.number, "New password must contain at least one number")
    .regex(PASSWORD_REGEX.specialChar, "New password must contain at least one special character"),
  confirmPassword: z.string().min(PASSWORD_REQUIREMENTS.minLength, `Confirm password must be at least ${PASSWORD_REQUIREMENTS.minLength} characters`),
}).refine((data) => data.newPassword === data.confirmPassword, {
  message: "Passwords don't match",
  path: ["confirmPassword"],
});

// Team archiving schemas
export const archiveTeamSchema = z.object({
  teamId: z.string().min(1, "Team ID is required"),
  archiveDate: z.coerce.date()
    .optional() // Defaults to now
    .refine((date) => !date || date <= new Date(), "Archive date cannot be in the future"),
  season: z.string().min(1, "Season is required"), // "2024-Fall Soccer"
});

export const updateTeamMembershipSchema = z.object({
  userId: z.string().min(1, "User ID is required"),
  teamId: z.string().min(1, "Team ID is required"),
  leftAt: z.coerce.date().optional(),
  season: z.string().optional(),
  joinedAt: z.coerce.date().optional(), // For validation purposes
}).refine((data) => {
  // Validate that leftAt is after joinedAt when both are present
  if (data.leftAt && data.joinedAt) {
    return data.leftAt >= data.joinedAt;
  }
  return true;
}, {
  message: "Team membership end date must be after join date",
  path: ["leftAt"]
}).refine((data) => {
  // Validate that dates are not unreasonably in the future
  const oneYearFromNow = new Date();
  oneYearFromNow.setFullYear(oneYearFromNow.getFullYear() + 1);
  
  if (data.leftAt && data.leftAt > oneYearFromNow) {
    return false;
  }
  if (data.joinedAt && data.joinedAt > oneYearFromNow) {
    return false;
  }
  return true;
}, {
  message: "Dates cannot be more than one year in the future",
  path: ["leftAt"]
});

export const insertUserOrganizationSchema = createInsertSchema(userOrganizations).omit({
  id: true,
  createdAt: true,
});

export const insertUserTeamSchema = createInsertSchema(userTeams).omit({
  id: true,
  createdAt: true,
  joinedAt: true, // Managed by system
  isActive: true, // Managed by system
}).extend({
  season: z.string().optional(),
  leftAt: z.coerce.date().optional(),
});

export const insertInvitationSchema = createInsertSchema(invitations).omit({
  id: true,
  createdAt: true,
  token: true,
  isUsed: true,
}).extend({
  email: z.string().email("Invalid email format"),
  role: z.enum(["athlete", "coach", "org_admin", "parent"]), // Removed site_admin from invitations
  teamIds: z.array(z.string()).optional(),
  // COPPA: coach-provided age data captured at invite-create time
  birthDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "birthDate must be in YYYY-MM-DD format").optional().nullable(),
  parentEmail: z.string().email("Invalid parent email format").trim().toLowerCase().optional().nullable(),
});

/** Max length of measurements.media_url (AM-FEAT-015 Phase 2). */
export const MEDIA_URL_MAX_LENGTH = 2048;

export const hasUrlCredentials = (u: string): boolean => {
  try {
    const parsed = new URL(u);
    return parsed.username !== "" || parsed.password !== "";
  } catch {
    // Fail closed: an unparseable URL is treated as carrying credentials
    return true;
  }
};

/**
 * Optional media link on a measurement: https only, public host, <= 2048 chars.
 * Empty / whitespace-only string is normalized to null (clears the link).
 * Rejects embedded whitespace/control characters and credentials
 * (e.g. https://youtube.com@evil.com), and stores the canonical WHATWG form
 * (lowercased host, percent-encoded path) rather than the raw input.
 */
export const mediaUrlSchema = z
  .preprocess(
    (val) => (typeof val === "string" ? (val.trim() === "" ? null : val.trim()) : val),
    z
      .string()
      .max(MEDIA_URL_MAX_LENGTH, `Media URL cannot exceed ${MEDIA_URL_MAX_LENGTH} characters`)
      .regex(/^[^\s\x00-\x1f\x7f]+$/, "Media URL must not contain spaces or control characters")
      .refine((u) => isSafePublicUrl(u), "Media URL must be a public HTTPS URL")
      .refine((u) => !hasUrlCredentials(u), "Media URL must not contain a username or password")
      .transform((u) => new URL(u).href)
      .refine(
        (href) => href.length <= MEDIA_URL_MAX_LENGTH,
        `Media URL cannot exceed ${MEDIA_URL_MAX_LENGTH} characters`,
      )
      .nullable(),
  )
  .optional();

export const insertMeasurementSchema = createInsertSchema(measurements).omit({
  id: true,
  age: true, // Age is calculated automatically
  createdAt: true,
  units: true,
  verifiedBy: true,
  isVerified: true,
  submittedBy: true, // Backend handles this automatically based on session
  teamContextAuto: true, // Managed by system
  // Set by the server only: event context by the event routes (storage eventContext),
  // organization from the team / event. Never accepted from a request body.
  eventId: true,
  eventNameSnapshot: true,
  eventDateSnapshot: true,
  organizationId: true,
  // Not accepted from a request body
  importSource: true,
  importBatchId: true,
}).extend({
  userId: z.string().min(1, "User is required"), // Changed from playerId to userId
  date: z.string().date("Date must be in YYYY-MM-DD format"), // Strict date validation
  // Accept any metric code - validation against active metrics happens at API level
  // This allows derived metrics and custom metrics to be recorded
  metric: z.string().min(1, "Metric is required").regex(/^[A-Z0-9_]+$/, "Invalid metric code format"),
  // Non-negative here; the metric-aware rule (0 only for metrics whose
  // validation_min <= 0, positive otherwise) is enforced in MeasurementService
  // via validateMeasurementValue().
  value: z.number().nonnegative("Value must not be negative"),
  flyInDistance: z.number().positive().optional(),
  // Auxiliary input for paired-input metrics (e.g., reps for 1RM-est metrics).
  // Server validates against the metric's auxiliaryInputConfig at insert time.
  auxiliaryValue: z.number().nullable().optional(),
  notes: z.string().max(1000, "Notes cannot exceed 1000 characters").optional(),
  mediaUrl: mediaUrlSchema,
  // Optional team context - will be auto-populated if not provided
  teamId: z.string().optional(),
  season: z.string().optional(),
});

// An anchored derived metric (calculationConfig.anchorMetric) must anchor on one of its own sources.
// Checked only when the payload carries both fields (a partial PATCH cannot be checked here).
function addAnchorMetricIssue(
  data: { dependentMetrics?: string[] | null; calculationConfig?: { anchorMetric?: string } | null },
  ctx: z.RefinementCtx
) {
  const anchor = data.calculationConfig?.anchorMetric;
  if (!anchor || !data.dependentMetrics) return;
  if (!data.dependentMetrics.some((d) => d.toUpperCase() === anchor.toUpperCase())) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "anchorMetric must be one of the dependent metrics",
      path: ['calculationConfig', 'anchorMetric'],
    });
  }
}

// sameRunInputs must be sources of the metric and are only honoured by the plain same_date strategy
// (not with latest_event or an anchorMetric).
// Checked only when the payload carries the fields (a partial PATCH cannot be checked here).
function addSameRunInputsIssue(
  data: {
    dependentMetrics?: string[] | null;
    calculationConfig?: { dateMatchStrategy?: string; sourceSelection?: string; anchorMetric?: string; sameRunInputs?: string[]; alternativeSources?: Record<string, string[]> } | null;
  },
  ctx: z.RefinementCtx
) {
  // alternativeSources: plain same_date only, and each key (the formula variable) is a dependent metric
  const alternatives = data.calculationConfig?.alternativeSources;
  if (alternatives) {
    const keyDeps = data.dependentMetrics?.map((d) => d.toUpperCase());
    if (
      data.calculationConfig?.dateMatchStrategy !== 'same_date' ||
      data.calculationConfig?.sourceSelection ||
      data.calculationConfig?.anchorMetric ||
      // keyDeps is unset when a patch omits dependentMetrics: MetricService then checks against the metric's dependents
      (keyDeps && !Object.keys(alternatives).every((k) => keyDeps.includes(k.toUpperCase()))) ||
      // a code that feeds another key cannot also be a formula variable of its own
      Object.values(alternatives).flat().some((c) => Object.keys(alternatives).some((k) => k.toUpperCase() === c.toUpperCase()))
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "alternativeSources requires the plain same_date strategy (no sourceSelection or anchorMetric), its keys must be dependent metrics, and no key may also be an alternative",
        path: ['calculationConfig', 'alternativeSources'],
      });
    }
  }
  const inputs = data.calculationConfig?.sameRunInputs;
  if (!inputs) return;
  const deps = data.dependentMetrics?.map((d) => d.toUpperCase());
  if (
    data.calculationConfig?.dateMatchStrategy !== 'same_date' ||
    data.calculationConfig?.sourceSelection ||
    data.calculationConfig?.anchorMetric ||
    (deps && !inputs.every((c) => deps.includes(c.toUpperCase())))
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "sameRunInputs requires the plain same_date strategy (no sourceSelection or anchorMetric) and must be dependent metrics",
      path: ['calculationConfig', 'sameRunInputs'],
    });
  }
}

// Shape of a derived metric's calculationConfig; the metric form dialog extends it.
export const derivedCalculationConfigSchema = z.object({
  dateMatchStrategy: z.enum(['same_date', 'latest_before', 'closest']),
  maxDateDifference: z.number().int().positive().optional(),
  missingSourceBehavior: z.enum(['skip', 'error']),
  sourceSelection: z.enum(['latest_event']).optional(),
  anchorMetric: z.string().max(50).optional(),
  sameRunInputs: z.array(z.string().max(50)).min(2).optional(),
  // A source code fed by other codes (see derived-sources.ts), e.g. { FLY10_TIME: ['FLY10_TIME_RI30'] }
  alternativeSources: z.record(z.string().max(50), z.array(z.string().max(50)).min(1)).optional(),
});

// Paired-input config (site admin metric routes only); computeFormula uses `load` and `reps`.
const auxiliaryInputConfigSchema = z.strictObject({
  label: z.string().min(1).max(100),
  unit: z.string().max(20),
  validationMin: z.number().optional(),
  validationMax: z.number().optional(),
  required: z.boolean(),
  computeFormula: z.string().min(1).max(1000),
  primaryInputLabel: z.string().min(1).max(100),
  primaryInputUnit: z.string().max(20),
});

export const insertSiteMetricSchema = createInsertSchema(siteMetrics).omit({
  id: true,
  createdAt: true,
  createdBy: true, // Set by backend from session
  updatedAt: true, // Managed by system
  isSystemDefault: true, // Only set internally
}).extend({
  auxiliaryInputConfig: auxiliaryInputConfigSchema.nullable().optional(),
  code: z.string()
    .min(1, "Metric code is required")
    .max(50, "Metric code must be 50 characters or less")
    .regex(/^[A-Z0-9_]+$/, "Metric code must contain only uppercase letters, numbers, and underscores")
    .refine((code) => !code.startsWith("_"), "Metric code cannot start with underscore"),
  label: z.string().min(1, "Label is required").max(100, "Label must be 100 characters or less"),
  category: z.string().max(50, "Category must be 50 characters or less").optional(),
  unit: z.string().max(20, "Unit must be 20 characters or less").optional(),
  metricType: z.enum(metricTypeEnum).default('lower_is_better'),
  isActive: z.boolean().default(true),
  displayOrder: z.number().int().optional(),
  description: z.string().max(5000).optional(),
  shortDescription: z.string().max(5000).optional(),
  whatItMeasures: z.string().max(5000).optional(),
  whyItMatters: z.string().max(5000).optional(),
  meaning: metricMeaningSchema({ scan: false }).optional(),
  availableOrgTypes: z.array(z.enum(organizationTypeEnum)).optional(),
  sportAssociations: z.array(z.string().max(50, "Sport code must be 50 characters or less").regex(/^[A-Z0-9_]+$/, "Sport code must be uppercase letters, numbers, and underscores")).optional(),
  validationMin: z.number().optional(),
  validationMax: z.number().optional(),
  decimalPrecision: z.number().int().min(0).max(10).default(3),
  displayFormat: z.enum(displayFormatEnum).default('decimal'),
  color: z.string().max(20).optional(),
  icon: z.string().max(50).optional(),
  // Derived metrics fields
  isDerived: z.boolean().default(false),
  formula: z.string().max(1000, "Formula must be 1000 characters or less").optional(),
  dependentMetrics: z.array(z.string()).optional(),
  calculationConfig: derivedCalculationConfigSchema.optional(),
}).superRefine((data, ctx) => {
  addAnchorMetricIssue(data, ctx);
  addSameRunInputsIssue(data, ctx);
  if (data.isDerived === true && data.auxiliaryInputConfig) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "A derived metric cannot have a paired-input config",
      path: ['auxiliaryInputConfig'],
    });
  }
  // Cross-field validation: If isDerived is true, formula is required
  if (data.isDerived === true) {
    if (!data.formula || data.formula.trim() === '') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Formula is required when isDerived is true",
        path: ['formula'],
      });
    }
    if (!data.calculationConfig) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Calculation config is required when isDerived is true",
        path: ['calculationConfig'],
      });
    }
  }
  // If isDerived is false, formula should not be set
  if (data.isDerived === false && data.formula) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Formula should not be set when isDerived is false",
      path: ['formula'],
    });
  }
});

export const updateSiteMetricSchema = z.object({
  label: z.string().min(1).max(100).optional(),
  category: z.string().max(50).optional(),
  unit: z.string().max(20).optional(),
  metricType: z.enum(metricTypeEnum).optional(),
  isActive: z.boolean().optional(),
  displayOrder: z.number().int().optional(),
  description: z.string().max(5000).optional(),
  shortDescription: z.string().max(5000).nullable().optional(),
  whatItMeasures: z.string().max(5000).nullable().optional(),
  whyItMatters: z.string().max(5000).nullable().optional(),
  meaning: metricMeaningSchema({ scan: false }).nullable().optional(),
  // Allow null to explicitly clear these array fields (undefined means "don't update")
  availableOrgTypes: z.array(z.enum(organizationTypeEnum)).nullable().optional(),
  sportAssociations: z.array(z.string().max(50, "Sport code must be 50 characters or less").regex(/^[A-Z0-9_]+$/, "Sport code must be uppercase letters, numbers, and underscores")).nullable().optional(),
  validationMin: z.number().optional(),
  validationMax: z.number().optional(),
  decimalPrecision: z.number().int().min(0).max(10).optional(),
  // No default here: a partial edit must not reset the format
  displayFormat: z.enum(displayFormatEnum).optional(),
  color: z.string().max(20).optional(),
  icon: z.string().max(50).optional(),
  // null clears it
  auxiliaryInputConfig: auxiliaryInputConfigSchema.nullable().optional(),
  // Derived metrics fields
  isDerived: z.boolean().optional(),
  formula: z.string().max(1000, "Formula must be 1000 characters or less").optional(),
  dependentMetrics: z.array(z.string()).nullable().optional(),
  calculationConfig: derivedCalculationConfigSchema.nullable().optional(),
}).superRefine((data, ctx) => {
  addAnchorMetricIssue(data, ctx);
  addSameRunInputsIssue(data, ctx);
  // Cross-field validation: If isDerived is being set to true, formula should be provided
  if (data.isDerived === true) {
    if (data.formula !== undefined && (!data.formula || data.formula.trim() === '')) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Formula is required when isDerived is true",
        path: ['formula'],
      });
    }
  }
  // If isDerived is being set to false, warn if formula is still set (unless explicitly cleared)
  if (data.isDerived === false && data.formula !== undefined && data.formula !== null && data.formula.trim() !== '') {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Formula should be cleared when isDerived is false",
      path: ['formula'],
    });
  }
});

export const insertOrganizationMetricSchema = createInsertSchema(organizationMetrics).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  organizationId: z.string().min(1, "Organization ID is required"),
  metricCode: z.string().min(1, "Metric code is required"),
  isEnabled: z.boolean().default(true),
  displayOrder: z.number().int().optional(),
  customLabel: z.string().max(100).optional(),
});

export const updateOrganizationMetricSchema = z.object({
  isEnabled: z.boolean().optional(),
  displayOrder: z.number().int().optional(),
  customLabel: z.string().max(100).optional(),
});

// Sports Schemas
export const insertSiteSportSchema = createInsertSchema(siteSports).omit({
  id: true,
  createdAt: true,
  createdBy: true, // Set by backend from session
  updatedAt: true, // Managed by system
  isSystemDefault: true, // Only set internally
}).extend({
  code: z.string()
    .min(1, "Sport code is required")
    .max(50, "Sport code must be 50 characters or less")
    .regex(/^[A-Z0-9_]+$/, "Sport code must contain only uppercase letters, numbers, and underscores")
    .refine((code) => !code.startsWith("_"), "Sport code cannot start with underscore"),
  name: z.string().min(1, "Name is required").max(100, "Name must be 100 characters or less"),
  description: z.string().optional(),
  icon: z.string().max(50).optional(),
  color: z.string().max(20).optional(),
  displayOrder: z.number().int().optional(),
  isActive: z.boolean().default(true),
});

export const updateSiteSportSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  description: z.string().optional(),
  icon: z.string().max(50).optional(),
  color: z.string().max(20).optional(),
  displayOrder: z.number().int().optional(),
  isActive: z.boolean().optional(),
});

// Positions Schemas
export const insertSitePositionSchema = createInsertSchema(sitePositions).omit({
  id: true,
  createdAt: true,
  createdBy: true, // Set by backend from session
  updatedAt: true, // Managed by system
  isSystemDefault: true, // Only set internally
}).extend({
  sportId: z.string().min(1, "Sport ID is required"),
  code: z.string()
    .min(1, "Position code is required")
    .max(20, "Position code must be 20 characters or less"),
  name: z.string().min(1, "Name is required").max(100, "Name must be 100 characters or less"),
  shortName: z.string().max(10).optional(),
  description: z.string().optional(),
  displayOrder: z.number().int().optional(),
  color: z.string().max(20).optional(),
  isActive: z.boolean().default(true),
});

export const updateSitePositionSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  shortName: z.string().max(10).optional(),
  description: z.string().optional(),
  displayOrder: z.number().int().optional(),
  color: z.string().max(20).optional(),
  isActive: z.boolean().optional(),
});

// Benchmark Schemas
export const insertSiteBenchmarkSchema = createInsertSchema(siteBenchmarks).omit({
  id: true,
  createdAt: true,
  createdBy: true, // Set by backend from session
  updatedAt: true, // Managed by system
  isSystemDefault: true, // Only set internally
}).extend({
  coachingNote: z.string().max(1000).nullable().optional(),
  metricCode: z.string().min(1, "Metric code is required").max(50),
  name: z.string().min(1, "Benchmark name is required").max(100),
  description: z.string().optional(),
  benchmarkValue: z.number().positive("Benchmark value must be positive").optional(),
  comparisonOperator: z.enum(['lte', 'gte', 'eq', 'range']).default('lte'),
  minValue: z.number().optional(),
  maxValue: z.number().optional(),
  tierGroupId: z.string().uuid().optional(),
  tierOrder: z.number().int().positive().optional(),
  tierName: z.string().max(50).optional(),
  tierColor: z.string().max(20).optional(),
  applicableOrgTypes: z.array(z.enum(organizationTypeEnum)).optional(),
  gender: z.enum(['Male', 'Female', 'Not Specified']).optional(),
  ageMin: z.number().int().min(5).max(100).optional(),
  ageMax: z.number().int().min(5).max(100).optional(),
  sport: z.string().min(1).max(50).optional().nullable(),
  position: z.string().min(1).max(50).optional().nullable(),
  level: z.string().max(50).optional(),
  isActive: z.boolean().default(true),
  displayOrder: z.number().int().optional(),
  color: z.string().max(20).optional(),
  icon: z.string().max(50).optional(),
}).refine(
  (data) => {
    if (data.ageMin !== undefined && data.ageMax !== undefined) {
      return data.ageMin <= data.ageMax;
    }
    return true;
  },
  { message: "Age minimum must be less than or equal to age maximum", path: ["ageMin"] }
).refine(
  (data) => {
    // Position requires sport to be set
    if (data.position && data.position.trim() !== '') {
      return data.sport && data.sport.trim() !== '';
    }
    return true;
  },
  { message: "Position requires sport to be set", path: ["position"] }
).refine(
  (data) => {
    // If comparison operator is 'range', minValue and maxValue are required
    if (data.comparisonOperator === 'range') {
      return data.minValue !== undefined && data.maxValue !== undefined;
    }
    return true;
  },
  { message: "Range benchmarks require both minValue and maxValue", path: ["minValue"] }
).refine(
  (data) => {
    // If comparison operator is 'range', minValue must be less than maxValue
    if (data.comparisonOperator === 'range' && data.minValue !== undefined && data.maxValue !== undefined) {
      return data.minValue < data.maxValue;
    }
    return true;
  },
  { message: "minValue must be less than maxValue for range benchmarks", path: ["minValue"] }
).refine(
  (data) => {
    // If comparison operator is NOT 'range', benchmarkValue is required
    if (data.comparisonOperator !== 'range') {
      return data.benchmarkValue !== undefined;
    }
    return true;
  },
  { message: "Non-range benchmarks require a benchmarkValue", path: ["benchmarkValue"] }
).refine(
  (data) => {
    // If tierGroupId is set, tierOrder and tierName are required
    if (data.tierGroupId !== undefined) {
      return data.tierOrder !== undefined && data.tierName !== undefined;
    }
    return true;
  },
  { message: "Tier benchmarks require tierOrder and tierName when tierGroupId is set", path: ["tierGroupId"] }
);

export const updateSiteBenchmarkSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  description: z.string().optional(),
  benchmarkValue: z.number().positive().optional(),
  comparisonOperator: z.enum(['lte', 'gte', 'eq', 'range']).optional(),
  minValue: z.number().optional(),
  maxValue: z.number().optional(),
  tierGroupId: z.string().uuid().optional(),
  tierOrder: z.number().int().positive().optional(),
  tierName: z.string().max(50).optional(),
  tierColor: z.string().max(20).optional(),
  applicableOrgTypes: z.array(z.enum(organizationTypeEnum)).optional(),
  gender: z.enum(['Male', 'Female', 'Not Specified']).optional(),
  ageMin: z.number().int().min(5).max(100).optional(),
  ageMax: z.number().int().min(5).max(100).optional(),
  sport: z.string().min(1).max(50).optional().nullable(),
  position: z.string().min(1).max(50).optional().nullable(),
  level: z.string().max(50).optional(),
  isActive: z.boolean().optional(),
  displayOrder: z.number().int().optional(),
  color: z.string().max(20).optional(),
  icon: z.string().max(50).optional(),
  coachingNote: z.string().max(1000).nullable().optional(),
}).refine(
  (data) => {
    if (data.ageMin !== undefined && data.ageMax !== undefined) {
      return data.ageMin <= data.ageMax;
    }
    return true;
  },
  { message: "Age minimum must be less than or equal to age maximum", path: ["ageMin"] }
).refine(
  (data) => {
    // Position requires sport to be set
    if (data.position && data.position.trim() !== '') {
      return data.sport && data.sport.trim() !== '';
    }
    return true;
  },
  { message: "Position requires sport to be set", path: ["position"] }
).refine(
  (data) => {
    // When switching to range mode, both min and max must be provided
    if (data.comparisonOperator === 'range') {
      return data.minValue !== undefined && data.maxValue !== undefined;
    }
    return true;
  },
  { message: "Range benchmarks require both minValue and maxValue", path: ["minValue"] }
).refine(
  (data) => {
    // If both min and max are being updated, ensure min < max
    if (data.minValue !== undefined && data.maxValue !== undefined) {
      return data.minValue < data.maxValue;
    }
    return true;
  },
  { message: "minValue must be less than maxValue", path: ["minValue"] }
);

export const insertCustomBenchmarkSchema = createInsertSchema(customBenchmarks).omit({
  id: true,
  createdAt: true,
  createdBy: true,
  updatedAt: true,
}).extend({
  organizationId: z.string().min(1, "Organization ID is required"),
  metricCode: z.string().min(1, "Metric code is required").max(50),
  name: z.string().min(1, "Benchmark name is required").max(100),
  description: z.string().optional(),
  benchmarkValue: z.number().positive("Benchmark value must be positive").optional(),
  comparisonOperator: z.enum(['lte', 'gte', 'eq', 'range']).default('lte'),
  minValue: z.number().optional(),
  maxValue: z.number().optional(),
  tierGroupId: z.string().uuid().optional(),
  tierOrder: z.number().int().positive().optional(),
  tierName: z.string().max(50).optional(),
  tierColor: z.string().max(20).optional(),
  gender: z.enum(['Male', 'Female', 'Not Specified']).optional(),
  ageMin: z.number().int().min(5).max(100).optional(),
  ageMax: z.number().int().min(5).max(100).optional(),
  sport: z.string().min(1).max(50).optional().nullable(),
  position: z.string().min(1).max(50).optional().nullable(),
  level: z.string().max(50).optional(),
  isActive: z.boolean().default(true),
  displayOrder: z.number().int().optional(),
  color: z.string().max(20).optional(),
  icon: z.string().max(50).optional(),
}).refine(
  (data) => {
    if (data.ageMin !== undefined && data.ageMax !== undefined) {
      return data.ageMin <= data.ageMax;
    }
    return true;
  },
  { message: "Age minimum must be less than or equal to age maximum", path: ["ageMin"] }
).refine(
  (data) => {
    // Position requires sport to be set
    if (data.position && data.position.trim() !== '') {
      return data.sport && data.sport.trim() !== '';
    }
    return true;
  },
  { message: "Position requires sport to be set", path: ["position"] }
).refine(
  (data) => {
    if (data.comparisonOperator === 'range') {
      return data.minValue !== undefined && data.maxValue !== undefined;
    }
    return true;
  },
  { message: "Range benchmarks require both minValue and maxValue", path: ["minValue"] }
).refine(
  (data) => {
    if (data.comparisonOperator === 'range' && data.minValue !== undefined && data.maxValue !== undefined) {
      return data.minValue < data.maxValue;
    }
    return true;
  },
  { message: "minValue must be less than maxValue for range benchmarks", path: ["minValue"] }
).refine(
  (data) => {
    if (data.comparisonOperator !== 'range') {
      return data.benchmarkValue !== undefined;
    }
    return true;
  },
  { message: "Non-range benchmarks require a benchmarkValue", path: ["benchmarkValue"] }
).refine(
  (data) => {
    // If tierGroupId is set, tierOrder and tierName are required
    if (data.tierGroupId !== undefined) {
      return data.tierOrder !== undefined && data.tierName !== undefined;
    }
    return true;
  },
  { message: "Tier benchmarks require tierOrder and tierName when tierGroupId is set", path: ["tierGroupId"] }
);

export const updateCustomBenchmarkSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  description: z.string().optional(),
  benchmarkValue: z.number().positive().optional(),
  comparisonOperator: z.enum(['lte', 'gte', 'eq', 'range']).optional(),
  minValue: z.number().optional(),
  maxValue: z.number().optional(),
  tierGroupId: z.string().uuid().optional(),
  tierOrder: z.number().int().positive().optional(),
  tierName: z.string().max(50).optional(),
  tierColor: z.string().max(20).optional(),
  gender: z.enum(['Male', 'Female', 'Not Specified']).optional(),
  ageMin: z.number().int().min(5).max(100).optional(),
  ageMax: z.number().int().min(5).max(100).optional(),
  sport: z.string().min(1).max(50).optional().nullable(),
  position: z.string().min(1).max(50).optional().nullable(),
  level: z.string().max(50).optional(),
  isActive: z.boolean().optional(),
  displayOrder: z.number().int().optional(),
  color: z.string().max(20).optional(),
  icon: z.string().max(50).optional(),
}).refine(
  (data) => {
    if (data.ageMin !== undefined && data.ageMax !== undefined) {
      return data.ageMin <= data.ageMax;
    }
    return true;
  },
  { message: "Age minimum must be less than or equal to age maximum", path: ["ageMin"] }
).refine(
  (data) => {
    // Position requires sport to be set
    if (data.position && data.position.trim() !== '') {
      return data.sport && data.sport.trim() !== '';
    }
    return true;
  },
  { message: "Position requires sport to be set", path: ["position"] }
).refine(
  (data) => {
    // When switching to range mode, both min and max must be provided
    if (data.comparisonOperator === 'range') {
      return data.minValue !== undefined && data.maxValue !== undefined;
    }
    return true;
  },
  { message: "Range benchmarks require both minValue and maxValue", path: ["minValue"] }
).refine(
  (data) => {
    // If both min and max are being updated, ensure min < max
    if (data.minValue !== undefined && data.maxValue !== undefined) {
      return data.minValue < data.maxValue;
    }
    return true;
  },
  { message: "minValue must be less than maxValue", path: ["minValue"] }
);

export const insertOrganizationBenchmarkSchema = createInsertSchema(organizationBenchmarks).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  organizationId: z.string().min(1, "Organization ID is required"),
  benchmarkId: z.string().min(1, "Benchmark ID is required"),
  benchmarkType: z.enum(['site', 'custom']),
  isEnabled: z.boolean().default(true),
  customName: z.string().max(100).optional(),
  displayOrder: z.number().int().optional(),
});

export const updateOrganizationBenchmarkSchema = z.object({
  isEnabled: z.boolean().optional(),
  customName: z.string().max(100).optional(),
  displayOrder: z.number().int().optional(),
});

// ============================================================================
// Benchmark Set Schemas
// ============================================================================

export const insertBenchmarkSetSchema = z.object({
  name: z.string().min(1, "Name is required").max(100),
  description: z.string().max(1000).optional(),
  sport: z.string().max(50).optional(),
  level: z.string().max(50).optional(),
  gender: z.enum(['Male', 'Female', 'Not Specified']).optional(),
  isTemplate: z.boolean().default(false),
});

export const updateBenchmarkSetSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  description: z.string().max(1000).optional(),
  sport: z.string().max(50).optional().nullable(),
  level: z.string().max(50).optional().nullable(),
  gender: z.enum(['Male', 'Female', 'Not Specified']).optional().nullable(),
  isTemplate: z.boolean().optional(),
  isActive: z.boolean().optional(),
});

export const insertBenchmarkSetItemSchema = z.object({
  benchmarkId: z.string().min(1, "Benchmark ID is required"),
  benchmarkType: z.enum(['site', 'custom']),
  displayOrder: z.number().int().min(0).optional(),
  customLabel: z.string().max(100).optional(),
});

export const updateBenchmarkSetItemSchema = z.object({
  displayOrder: z.number().int().min(0).optional(),
  customLabel: z.string().max(100).optional().nullable(),
});

export const reorderBenchmarkSetItemsSchema = z.object({
  items: z.array(z.object({
    id: z.string().min(1),
    displayOrder: z.number().int().min(0),
  })).min(1).max(1000), // Prevent DoS with excessive items
});

export const toggleSiteSetVisibilitySchema = z.object({
  isEnabled: z.boolean(),
});

// Report Schemas
export const insertReportSchema = createInsertSchema(reports).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
  createdBy: true, // Set from session
  // Not accepted on create
  coachNotes: true,
  resultNotes: true,
  archivedAt: true,
}).extend({
  organizationId: z.string().min(1, "Organization ID is required"),
  name: z.string().min(1, "Report name is required").max(200),
  description: z.string().optional(),
  reportType: z.enum(['team', 'individual']),
  config: z.object({
    timeframe: z.object({
      type: z.enum(['preset', 'custom']),
      preset: z.enum(['season', 'year', 'all_time']).optional(),
      customStart: z.string().optional(), // ISO date string
      customEnd: z.string().optional(), // ISO date string
    }),
    metrics: z.array(z.string()).min(1, "At least one metric is required"),
    benchmarks: z.object({
      site: z.array(z.string()).optional(), // Site benchmark IDs
      custom: z.array(z.string()).optional(), // Custom benchmark IDs
      // userDefined applies to team reports only (individual reads benchmarks from site/custom)
      userDefined: z.array(z.object({
        metricCode: z.string(),
        value: z.number().positive(),
        label: z.string().max(100),
      })).optional(),
    }).optional(),
    charts: z.object({
      radar: z.boolean().optional(),
      benchmarkStanding: z.boolean().optional(),
      trends: z.boolean().optional(),
      distribution: z.boolean().optional(),
      fvProfile: z.boolean().optional(),
      sprintRuns: z.boolean().optional(),
      flyRuns: z.boolean().optional(),
      sprintRunsDetail: z.enum(RUN_DETAILS).optional(),
      flyRunsDetail: z.enum(RUN_DETAILS).optional(),
      leaderboard: z.boolean().optional(),
      tierDistribution: z.boolean().optional(),
      boxSwarm: z.boolean().optional(),
    }).optional(),
    compositeIndex: z.object({
      enabled: z.boolean(),
      weights: z.record(z.string(), z.number().min(0).max(1)), // metricCode -> weight (0-1)
    }).optional(),
    filters: z.object({
      teamIds: z.array(z.string()).optional(),
      gender: z.enum(['Male', 'Female', 'Not Specified']).optional(),
      positions: z.array(z.string()).optional(),
    }).optional(),
    // Event scoping: the event report list and ReportService filter on config.eventId
    eventId: z.string().uuid().optional(),
    includeEventPercentiles: z.boolean().optional(),
    groupComparison: z.boolean().optional(),
    // Individual report athlete identifiers
    athleteIds: z.array(z.string()).optional(), // Array of athlete IDs (used in creation)
    athleteId: z.string().optional(), // Single athlete ID (stored in database)
    // Audience for tailored AI coaching insights language
    audience: z.enum(['coach', 'athlete', 'parent']).optional(),
    showTrends: z.boolean().optional(),
  }),
  isTemplate: z.boolean().default(false),
});

export const updateReportSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  description: z.string().optional(),
  config: z.object({
    timeframe: z.object({
      type: z.enum(['preset', 'custom']),
      preset: z.enum(['season', 'year', 'all_time']).optional(),
      customStart: z.string().optional(),
      customEnd: z.string().optional(),
    }).optional(),
    metrics: z.array(z.string()).min(1).optional(),
    benchmarks: z.object({
      site: z.array(z.string()).optional(),
      custom: z.array(z.string()).optional(),
      // userDefined applies to team reports only (individual reads benchmarks from site/custom)
      userDefined: z.array(z.object({
        metricCode: z.string(),
        value: z.number().positive(),
        label: z.string().max(100),
      })).optional(),
    }).optional(),
    charts: z.object({
      radar: z.boolean().optional(),
      benchmarkStanding: z.boolean().optional(),
      trends: z.boolean().optional(),
      distribution: z.boolean().optional(),
      fvProfile: z.boolean().optional(),
      sprintRuns: z.boolean().optional(),
      flyRuns: z.boolean().optional(),
      sprintRunsDetail: z.enum(RUN_DETAILS).optional(),
      flyRunsDetail: z.enum(RUN_DETAILS).optional(),
      leaderboard: z.boolean().optional(),
      tierDistribution: z.boolean().optional(),
      boxSwarm: z.boolean().optional(),
    }).optional(),
    compositeIndex: z.object({
      enabled: z.boolean(),
      weights: z.record(z.string(), z.number().min(0).max(1)),
    }).optional(),
    filters: z.object({
      teamIds: z.array(z.string()).optional(),
      gender: z.enum(['Male', 'Female', 'Not Specified']).optional(),
      positions: z.array(z.string()).optional(),
    }).optional(),
    // Event scoping: the event report list and ReportService filter on config.eventId
    eventId: z.string().uuid().optional(),
    includeEventPercentiles: z.boolean().optional(),
    groupComparison: z.boolean().optional(),
    // Individual report athlete identifiers
    athleteIds: z.array(z.string()).optional(), // Array of athlete IDs (used in creation)
    athleteId: z.string().optional(), // Single athlete ID (stored in database)
    // Audience for tailored AI coaching insights language
    audience: z.enum(['coach', 'athlete', 'parent']).optional(),
    showTrends: z.boolean().optional(),
  }).optional(),
  isTemplate: z.boolean().optional(),
});

export const insertReportSnapshotSchema = createInsertSchema(reportSnapshots).omit({
  id: true,
  publicToken: true, // Generated by backend
  createdAt: true,
  createdBy: true, // Set from session
  viewCount: true, // Managed by system
  lastViewedAt: true, // Managed by system
  revokedAt: true, // Managed by system
  revokedBy: true, // Managed by system
  // Not accepted from a request body
  containsMinorData: true,
  publicAccessRestricted: true,
}).extend({
  reportId: z.string().min(1, "Report ID is required"),
  snapshotData: z.object({
    reportConfig: z.any(), // Full report configuration
    generatedAt: z.string(), // ISO timestamp
    generatedBy: z.string(), // User ID
    dataSnapshot: z.any(), // Complete computed report data
  }),
  expiresAt: z.date().or(z.string()), // Allow Date object or ISO string
  isActive: z.boolean().default(true),
});

export const insertReportBenchmarkSchema = createInsertSchema(reportBenchmarks).omit({
  id: true,
  createdAt: true,
}).extend({
  reportId: z.string().min(1, "Report ID is required"),
  metricCode: z.string().min(1, "Metric code is required").max(50),
  name: z.string().min(1, "Benchmark name is required").max(100),
  benchmarkValue: z.number().positive("Benchmark value must be positive"),
  comparisonOperator: z.enum(['lte', 'gte', 'eq']).default('lte'),
  gender: z.enum(['Male', 'Female', 'Not Specified']).optional(),
  ageMin: z.number().int().min(5).max(100).optional(),
  ageMax: z.number().int().min(5).max(100).optional(),
  position: z.string().max(50).optional(),
}).refine(
  (data) => {
    if (data.ageMin !== undefined && data.ageMax !== undefined) {
      return data.ageMin <= data.ageMax;
    }
    return true;
  },
  { message: "Age minimum must be less than or equal to age maximum", path: ["ageMin"] }
);

// Types
export type InsertOrganization = z.infer<typeof insertOrganizationSchema>;
export type UpdateOrganization = z.infer<typeof updateOrganizationSchema>;
export type UpdateOrganizationStatus = z.infer<typeof updateOrganizationStatusSchema>;
export type DeleteOrganization = z.infer<typeof deleteOrganizationSchema>;

export type InsertTeam = z.infer<typeof insertTeamSchema>;

export type InsertUser = z.infer<typeof insertUserSchema>;
export type InsertOAuthUser = z.infer<typeof insertOAuthUserSchema>;
export type UpdateProfile = z.infer<typeof updateProfileSchema>;
export type ChangePassword = z.infer<typeof changePasswordSchema>;
export type ArchiveTeam = z.infer<typeof archiveTeamSchema>;
export type UpdateTeamMembership = z.infer<typeof updateTeamMembershipSchema>;

export type InsertAthleteProfile = z.infer<typeof insertAthleteProfileSchema>;

// Schema for creating site admin users
export const createSiteAdminSchema = z.object({
  username: z.string().refine((username) => {
    const result = validateUsername(username);
    return result.valid;
  }, {
    error: (iss) => validateUsername(String(iss.input)).errors[0] || "Invalid username",
  }),
  firstName: z.string().min(1, "First name is required"),
  lastName: z.string().min(1, "Last name is required"),
  password: z.string()
    .min(PASSWORD_REQUIREMENTS.minLength, `Password must be at least ${PASSWORD_REQUIREMENTS.minLength} characters`)
    .regex(PASSWORD_REGEX.lowercase, "Password must contain at least one lowercase letter")
    .regex(PASSWORD_REGEX.uppercase, "Password must contain at least one uppercase letter")
    .regex(PASSWORD_REGEX.number, "Password must contain at least one number")
    .regex(PASSWORD_REGEX.specialChar, "Password must contain at least one special character"),
});

export type CreateSiteAdmin = z.infer<typeof createSiteAdminSchema>;

export type InsertUserOrganization = z.infer<typeof insertUserOrganizationSchema>;

export type InsertUserTeam = z.infer<typeof insertUserTeamSchema>;

export type InsertInvitation = z.infer<typeof insertInvitationSchema>;
export type InsertAuditLog = typeof auditLogs.$inferInsert;
export type InsertEmailVerificationToken = typeof emailVerificationTokens.$inferInsert;

export type InsertMeasurement = z.infer<typeof insertMeasurementSchema>;

export type InsertSiteMetric = z.infer<typeof insertSiteMetricSchema>;
export type UpdateSiteMetric = z.infer<typeof updateSiteMetricSchema>;

export type InsertOrganizationMetric = z.infer<typeof insertOrganizationMetricSchema>;
export type UpdateOrganizationMetric = z.infer<typeof updateOrganizationMetricSchema>;

export type InsertSiteSport = z.infer<typeof insertSiteSportSchema>;
export type UpdateSiteSport = z.infer<typeof updateSiteSportSchema>;

export type InsertSitePosition = z.infer<typeof insertSitePositionSchema>;
export type UpdateSitePosition = z.infer<typeof updateSitePositionSchema>;

export type InsertSiteBenchmark = z.infer<typeof insertSiteBenchmarkSchema>;
export type UpdateSiteBenchmark = z.infer<typeof updateSiteBenchmarkSchema>;

// Tier definition for a single tier in a group
export const tierDefinitionSchema = z.object({
  tierName: z.string().min(1).max(50),
  tierOrder: z.number().int().min(1),
  tierColor: z.string().max(20).optional(),
  // For range benchmarks
  minValue: z.number().optional(),
  maxValue: z.number().optional(),
  // For single-value benchmarks
  benchmarkValue: z.number().optional(),
}).refine(
  (data) => {
    // Validate minValue < maxValue when both are provided
    if (data.minValue !== undefined && data.maxValue !== undefined) {
      return data.minValue < data.maxValue;
    }
    return true;
  },
  { message: "minValue must be less than maxValue", path: ["minValue"] }
);

export type TierDefinition = z.infer<typeof tierDefinitionSchema>;

// Schema for creating a tier group (batch creation)
export const insertTierGroupSchema = z.object({
  metricCode: z.string().min(1).max(50),
  name: z.string().min(1).max(100), // Base name for the group
  description: z.string().max(1000).optional(),
  comparisonOperator: z.enum(['lte', 'gte', 'eq', 'range']),
  tiers: z.array(tierDefinitionSchema).min(2, "Tier group must have at least 2 tiers").max(10, "Tier group must have at most 10 tiers"),
  // Shared filters
  gender: z.enum(['Male', 'Female', 'Not Specified']).optional(),
  ageMin: z.number().int().min(0).optional(),
  ageMax: z.number().int().max(100).optional(),
  sport: z.string().trim().max(50).optional(),
  position: z.string().trim().max(50).optional(),
  level: z.string().max(50).optional(),
  applicableOrgTypes: z.array(z.enum(organizationTypeEnum)).optional(),
}).refine(data => {
  // Validate tier orders are sequential starting from 1
  const orders = data.tiers.map(t => t.tierOrder).sort((a, b) => a - b);
  return orders.every((o, i) => o === i + 1);
}, { message: "Tier orders must be sequential (1, 2, 3...)" })
.refine(data => {
  // Validate unique tier names
  const names = data.tiers.map(t => t.tierName.toLowerCase());
  return new Set(names).size === names.length;
}, { message: "Tier names must be unique within the group" })
.refine(data => {
  // Validate ageMin <= ageMax when both are provided
  if (data.ageMin !== undefined && data.ageMax !== undefined) {
    return data.ageMin <= data.ageMax;
  }
  return true;
}, { message: "Age minimum must be less than or equal to age maximum", path: ["ageMin"] })
.refine(data => !data.position || !!data.sport, { message: "Position requires sport to be set", path: ["position"] });

export type InsertTierGroup = z.infer<typeof insertTierGroupSchema>;

export type InsertCustomBenchmark = z.infer<typeof insertCustomBenchmarkSchema>;
export type UpdateCustomBenchmark = z.infer<typeof updateCustomBenchmarkSchema>;

export type InsertOrganizationBenchmark = z.infer<typeof insertOrganizationBenchmarkSchema>;
export type UpdateOrganizationBenchmark = z.infer<typeof updateOrganizationBenchmarkSchema>;

export type InsertBenchmarkSet = z.infer<typeof insertBenchmarkSetSchema>;
export type UpdateBenchmarkSet = z.infer<typeof updateBenchmarkSetSchema>;
export type InsertBenchmarkSetItem = z.infer<typeof insertBenchmarkSetItemSchema>;
export type UpdateBenchmarkSetItem = z.infer<typeof updateBenchmarkSetItemSchema>;
export type ReorderBenchmarkSetItems = z.infer<typeof reorderBenchmarkSetItemsSchema>;

export type InsertReport = z.infer<typeof insertReportSchema>;
export type UpdateReport = z.infer<typeof updateReportSchema>;

export type InsertReportSnapshot = z.infer<typeof insertReportSnapshotSchema>;

export type InsertReportBenchmark = z.infer<typeof insertReportBenchmarkSchema>;
export type InsertAthlete = z.infer<typeof insertAthleteSchema>;

// Consolidated athlete creation schema
export const insertAthleteSchema = z.object({
  firstName: z.string().min(1, "First name is required"),
  lastName: z.string().min(1, "Last name is required"),
  emails: z.array(z.string().email("Invalid email format")).optional(),
  birthDate: z.string().optional(),
  graduationYear: z.coerce.number().int().min(2000).max(2040).optional(),
  school: z.string().optional(),
  phoneNumbers: z.array(z.string()).optional(),
  // Sports and positions are now dynamic - stored as codes from site_sports and site_positions tables
  sports: z.array(z.string().min(1, "Sport code required")).optional(),
  positions: z.array(z.string().min(1, "Position code required")).optional(),
  height: z.coerce.number().optional(),
  weight: z.coerce.number().optional(),
  gender: z.enum(["Male", "Female", "Not Specified"]).optional(),
  teamIds: z.array(z.string()).optional(),
  organizationId: z.string().optional(),
  parentEmail: z.string().email("Invalid email format").optional().nullable(),
});

// Legacy compatibility exports removed - use Athlete types instead

// Site Settings validation schemas
// Derived from packages/shared/ai-models.ts - edit the registry, not this list

export const updateSiteSettingsSchema = z.object({
  aiModel: z.enum(AI_MODELS).optional(),
  wellnessModuleEnabled: z.boolean().optional(),
  sprintFvEnabled: z.boolean().optional(),
  // Whole-object replace; null or {} resets every slot to the code default
  aiPromptOverrides: aiPromptOverridesSchema.nullable().optional(),
});

export const insertSiteSettingsSchema = createInsertSchema(siteSettings).omit({
  id: true,
  updatedAt: true,
  updatedBy: true,
  // Not accepted here
  sprintFvEnabled: true,
  aiPromptOverrides: true,
});

// Report Insights validation schemas
export const updateReportInsightsSchema = z.object({
  coachingInsights: z.string().trim().min(1, "Insights cannot be empty").max(10000, "Insights must be 10000 characters or less"),
});

// Goal validation schemas
export const insertGoalSchema = createInsertSchema(goals).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
  achievedAt: true, // Managed by system when status changes to 'achieved'
}).extend({
  userId: z.string().min(1, "User ID is required"),
  metric: z.string().min(1, "Metric is required"),
  goalType: z.enum(goalTypeEnum),
  targetValue: z.number().positive("Target value must be positive"),
  baselineValue: z.number().nonnegative("Baseline value must be non-negative"),
  currentValue: z.number().nonnegative("Current value must be non-negative").optional(),
  targetDate: z.string().date("Target date must be in YYYY-MM-DD format"),
  status: z.enum(goalStatusEnum).default('active'),
  notes: z.string().max(1000, "Notes cannot exceed 1000 characters").optional(),
}).refine(
  (data) => {
    const targetDate = new Date(data.targetDate);
    const now = new Date();
    now.setHours(0, 0, 0, 0); // Reset to start of day for fair comparison
    return targetDate >= now;
  },
  {
    message: "Target date must be today or in the future",
    path: ["targetDate"],
  }
);

export const updateGoalSchema = z.object({
  metric: z.string().min(1).optional(),
  goalType: z.enum(goalTypeEnum).optional(),
  targetValue: z.number().positive().optional(),
  baselineValue: z.number().nonnegative().optional(),
  currentValue: z.number().nonnegative().optional(),
  targetDate: z.string().date().optional(),
  status: z.enum(goalStatusEnum).optional(),
  notes: z.string().max(1000).optional(),
}).strict().refine(
  (data) => {
    if (data.targetDate) {
      const targetDate = new Date(data.targetDate);
      const now = new Date();
      now.setHours(0, 0, 0, 0);
      return targetDate >= now;
    }
    return true;
  },
  {
    message: "Target date must be today or in the future",
    path: ["targetDate"],
  }
);

export type InsertGoal = z.infer<typeof insertGoalSchema>;
export type UpdateGoal = z.infer<typeof updateGoalSchema>;
export type InsertMembershipRequest = typeof membershipRequests.$inferInsert;

export const insertMembershipRequestSchema = createInsertSchema(membershipRequests).omit({
  id: true,
  createdAt: true,
  processedAt: true,
  processedBy: true,
}).extend({
  userId: z.string().min(1, "User ID is required"),
  organizationId: z.string().min(1, "Organization ID is required"),
  status: z.enum(membershipRequestStatusEnum).default('pending'),
  requestedRole: z.string().default('athlete'),
  discoveryMethod: z.enum(membershipRequestDiscoveryMethodEnum).optional(),
});

export const createMembershipRequestSchema = z.object({
  organizationId: z.string().min(1, "Organization ID is required"),
  discoveryMethod: z.enum(membershipRequestDiscoveryMethodEnum).optional(),
});

export type CreateMembershipRequest = z.infer<typeof createMembershipRequestSchema>;

// Organization membership settings update schema
export const updateOrgMembershipSettingsSchema = z.object({
  isPublicDirectory: z.boolean().optional(),
  allowMembershipRequests: z.boolean().optional(),
  autoApproveRequests: z.boolean().optional(),
});

export type UpdateOrgMembershipSettings = z.infer<typeof updateOrgMembershipSettingsSchema>;
export type InsertEvent = z.infer<typeof insertEventSchema>;
export type UpdateEvent = z.infer<typeof updateEventSchema>;
export type InsertEventRegistration = z.infer<typeof insertEventRegistrationSchema>;
export type UpdateEventRegistration = z.infer<typeof updateEventRegistrationSchema>;
export type InsertEventInvitation = z.infer<typeof insertEventInvitationSchema>;
export type InsertEventMetric = z.infer<typeof insertEventMetricSchema>;

// Push Subscription Insert Schema
export const insertPushSubscriptionSchema = createInsertSchema(pushSubscriptions).omit({
  id: true,
  createdAt: true,
  lastUsedAt: true,
}).extend({
  endpoint: z.string().url("Invalid endpoint URL"),
  p256dh: z.string().min(1, "Public key is required"),
  auth: z.string().min(1, "Auth secret is required"),
  deviceName: z.string().max(100).optional(),
});

// Notification Preferences Update Schema
export const updateNotificationPreferencesSchema = z.object({
  pushEnabled: z.boolean().optional(),
  emailEnabled: z.boolean().optional(),
  pushWellnessSurveys: z.boolean().optional(),
  pushWellnessDigest: z.boolean().optional(),
  pushNewMeasurements: z.boolean().optional(),
  pushTeamAnnouncements: z.boolean().optional(),
  emailWellnessSurveys: z.boolean().optional(),
  emailWellnessDigest: z.boolean().optional(),
  emailNewMeasurements: z.boolean().optional(),
  emailTeamAnnouncements: z.boolean().optional(),
  quietHoursEnabled: z.boolean().optional(),
  quietHoursStart: z.string().regex(/^\d{2}:\d{2}$/, "Time must be in HH:MM format").optional(),
  quietHoursEnd: z.string().regex(/^\d{2}:\d{2}$/, "Time must be in HH:MM format").optional(),
  quietHoursTimezone: z.string().optional(),
});

// Org Notification Settings Update Schema
export const updateOrgNotificationSettingsSchema = z.object({
  pushEnabled: z.boolean().optional(),
  wellnessSurveysEnabled: z.boolean().optional(),
  wellnessDigestEnabled: z.boolean().optional(),
  newMeasurementsEnabled: z.boolean().optional(),
  teamAnnouncementsEnabled: z.boolean().optional(),
  digestTime: z.string().regex(/^\d{2}:\d{2}$/, "Time must be in HH:MM format").optional(),
  digestSkipWeekends: z.boolean().optional(),
  digestTimezone: z.string().optional(),
  defaultPushWellnessSurveys: z.boolean().optional(),
  defaultPushMeasurements: z.boolean().optional(),
  defaultPushAnnouncements: z.boolean().optional(),
  defaultEmailWellnessSurveys: z.boolean().optional(),
  defaultEmailMeasurements: z.boolean().optional(),
  defaultEmailAnnouncements: z.boolean().optional(),
});

export type InsertPushSubscription = z.infer<typeof insertPushSubscriptionSchema>;
export type UpdateNotificationPreferences = z.infer<typeof updateNotificationPreferencesSchema>;
export type UpdateOrgNotificationSettings = z.infer<typeof updateOrgNotificationSettingsSchema>;

// Event Validation Schemas
const baseEventSchema = createInsertSchema(events).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
  resultsPublishedAt: true,
  resultsPublishedBy: true,
  isFrozen: true,
  frozenAt: true,
  frozenBy: true,
  frozenReason: true,
}).extend({
  name: z.string().min(1, "Event name is required"),
  description: z.string().optional(),
  location: z.string().optional(),
  eventType: z.string().optional(),
  startDate: z.coerce.date({ error: (iss) => iss.input === undefined ? "Start date is required" : "Start date must be a valid date" }),
  endDate: z.coerce.date().optional().nullable(),
  timezone: z.string().default("America/New_York"),
  organizationId: z.string().optional(),
  visibility: z.enum(eventVisibilityEnum).default("org_private"),
  registrationMode: z.enum(registrationModeEnum).default("open"),
  status: z.enum(eventStatusEnum).default("draft"),
  registrationOpensAt: z.coerce.date().optional().nullable(),
  registrationClosesAt: z.coerce.date().optional().nullable(),
  maxRegistrations: z.number().int().positive().optional().nullable(),
  eventCode: z.string().optional().nullable(),
  resultsVisibility: z.enum(resultsVisibilityEnum).default("after_event"),
  createdBy: z.string().optional(),
});

export const insertEventSchema = baseEventSchema.refine((data) => {
  // If endDate exists, it must be >= startDate
  if (data.endDate && data.startDate) {
    return data.endDate >= data.startDate;
  }
  return true;
}, {
  message: "End date must be equal to or after start date",
  path: ["endDate"],
}).refine((data) => {
  // If registrationClosesAt exists and registrationOpensAt exists,
  // registrationClosesAt must be >= registrationOpensAt
  if (data.registrationClosesAt && data.registrationOpensAt) {
    return data.registrationClosesAt >= data.registrationOpensAt;
  }
  return true;
}, {
  message: "Registration close date must be equal to or after registration open date",
  path: ["registrationClosesAt"],
});

export const updateEventSchema = baseEventSchema.partial().extend({
  // zod 4 applies a default inside partial(); an update must not reset these when the field is absent
  timezone: z.string().optional(),
  visibility: z.enum(eventVisibilityEnum).optional(),
  registrationMode: z.enum(registrationModeEnum).optional(),
  status: z.enum(eventStatusEnum).optional(),
  resultsVisibility: z.enum(resultsVisibilityEnum).optional(),
  description: z.string().nullable().optional(),
  location: z.string().nullable().optional(),
  endDate: z.coerce.date().nullable().optional(),
  // Freeze-related fields for updates
  isFrozen: z.boolean().optional(),
  frozenAt: z.coerce.date().nullable().optional(),
  frozenBy: z.string().nullable().optional(),
  frozenReason: z.string().nullable().optional(),
  // Results publishing fields
  resultsPublishedAt: z.coerce.date().nullable().optional(),
  resultsPublishedBy: z.string().nullable().optional(),
  // Audit fields
  updatedAt: z.coerce.date().nullable().optional(),
});

export const insertEventRegistrationSchema = createInsertSchema(eventRegistrations).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
  requestedAt: true,
}).extend({
  eventId: z.string({ error: (iss) => iss.input === undefined ? "Event ID is required" : undefined }),
  userId: z.string({ error: (iss) => iss.input === undefined ? "User ID is required" : undefined }),
  userFullNameSnapshot: z.string({ error: (iss) => iss.input === undefined ? "User full name is required" : undefined }),
  organizationIdSnapshot: z.string().optional().nullable(),
  organizationNameSnapshot: z.string().optional().nullable(),
  status: z.enum(registrationStatusEnum).default("pending"),
  discoveryMethod: z.string().optional().nullable(),
  athleteNotes: z.string().optional().nullable(),
  adminNotes: z.string().optional().nullable(),
});

// Update schema for event registrations - includes workflow fields
export const updateEventRegistrationSchema = z.object({
  status: z.enum(registrationStatusEnum).optional(),
  registrationNumber: z.number().int().positive().optional().nullable(),
  waitlistPosition: z.number().int().positive().optional().nullable(),
  // Approval workflow
  approvedAt: z.coerce.date().nullable().optional(),
  approvedBy: z.string().nullable().optional(),
  // Decline workflow
  declinedAt: z.coerce.date().nullable().optional(),
  declinedBy: z.string().nullable().optional(),
  declineReason: z.string().nullable().optional(),
  // Check-in workflow
  checkedInAt: z.coerce.date().nullable().optional(),
  checkedInBy: z.string().nullable().optional(),
  completedAt: z.coerce.date().nullable().optional(),
  // Notes
  athleteNotes: z.string().nullable().optional(),
  adminNotes: z.string().nullable().optional(),
  // Audit
  updatedAt: z.coerce.date().nullable().optional(),
});

export const insertEventInvitationSchema = createInsertSchema(eventInvitations).omit({
  id: true,
  createdAt: true,
}).extend({
  eventId: z.string({ error: (iss) => iss.input === undefined ? "Event ID is required" : undefined }),
  userId: z.string().optional().nullable(),
  email: z.string().email().optional().nullable(),
  token: z.string({ error: (iss) => iss.input === undefined ? "Invitation token is required" : undefined }),
  status: z.enum(eventInvitationStatusEnum).optional(),
  invitedBy: z.string().optional().nullable(),
  expiresAt: z.coerce.date({ error: (iss) => iss.input === undefined ? "Expiration date is required" : undefined }),
  // Workflow fields - can be set during creation
  emailSent: z.boolean().optional(),
  emailSentAt: z.coerce.date().nullable().optional(),
  acceptedAt: z.coerce.date().nullable().optional(),
  declinedAt: z.coerce.date().nullable().optional(),
  cancelledAt: z.coerce.date().nullable().optional(),
  cancelledBy: z.string().nullable().optional(),
});

export const insertEventMetricSchema = createInsertSchema(eventMetrics).omit({
  id: true,
  createdAt: true,
}).extend({
  eventId: z.string({ error: (iss) => iss.input === undefined ? "Event ID is required" : undefined }),
  metricCode: z.string({ error: (iss) => iss.input === undefined ? "Metric code is required" : undefined }),
  displayOrder: z.number().int().optional(),
  isRequired: z.boolean().optional(),
  customLabel: z.string().optional().nullable(),
});
