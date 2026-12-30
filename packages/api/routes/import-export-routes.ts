/**
 * Import/Export routes - handles CSV/photo import and data export endpoints
 * Extracted from routes.ts for better maintainability
 */

import { parseFlyInInput, parseFlyRunInChoice, FLY10_CODE_BY_RUN_IN_YD, OCR_FLY10_NEUTRAL_METRIC } from "@shared/fly-run-in";
import type { Express, Request, Response } from "express";
import multer from "multer";
import rateLimit from "express-rate-limit";
import { storage } from "../storage";
import { requireAuth } from "../middleware";
import { shouldSkipRateLimiting } from "../utils/rate-limit-utils";
import { sanitizeCSVValue } from "../utils/csv-utils";
import { ocrService } from "../ocr/ocr-service";
import { findBestAthleteMatch, type MatchingCriteria, type MatchResult } from "../athlete-matching";
import { isSiteAdmin } from "@shared/auth-utils";
import { isOwnBirthDateLocked, isUnderAgeOrUnknownDob, MINOR_AGE_THRESHOLD, OWN_BIRTH_DATE_LOCKED_MESSAGE } from "@shared/coppa-utils";
import { parseImportValue, formatMeasurement } from "@shared/duration-format";
import { OCR_REQUIRED_CHOICE_MESSAGES, type OcrRequiredChoice } from "@shared/ocr-types";
import { COMMON_METRICS, type ImportResult } from "@shared/import-types";
import { globalAthleteService } from "../services/global-athlete-service";
import { isValidEmail } from "@shared/email-validation";
import { templateGeneratorService } from "../services/template-generator-service";
import { metricService } from "../services/metric-service";
import { getPgErrorCode, PG_UNIQUE_VIOLATION } from "../lib/pg-error";
import { importValidationService, type ValidationContext } from "../services/import-validation-service";
import { logAuthorizationFailure } from "../helpers/audit-logging";
import { getCachedUserOrganizations } from "../helpers/cached-org-access";
import { and, eq, inArray } from "drizzle-orm";
import { users, userTeams, userOrganizations, siteMetrics, customOrgMetrics, type SiteMetric, type User } from "@shared/schema";
import { DerivedMetricCalculator } from "../services/derived-metric-calculator";
import { assertCanEnterMetric, MovementQualityPermissionError } from "../services/measurement-service";
import { getOrgRole, isMeasurementWriterRole } from "../permissions/measurement-helpers";
import { db } from "../db";

/**
 * Remove an athlete that a CSV row auto-created (create_athletes) when the same row then failed, so a failed
 * row leaves nothing behind. The athlete has no measurements yet (the write is what failed); only the team and
 * organization links added during creation exist. Best effort: a cleanup failure is logged, not thrown, so it
 * cannot mask the row's own error.
 */
async function removeAutoCreatedAthlete(userId: string): Promise<void> {
  try {
    // One transaction: either the athlete and its links are all removed, or none of them are
    await db.transaction(async (tx) => {
      await tx.delete(userTeams).where(eq(userTeams.userId, userId));
      await tx.delete(userOrganizations).where(eq(userOrganizations.userId, userId));
      await tx.delete(users).where(eq(users.id, userId));
    });
  } catch (cleanupError) {
    console.warn(`[CSV IMPORT] Could not remove auto-created athlete ${userId} after a failed row:`, cleanupError);
  }
}

/**
 * Match an imported name against the athletes of one organization (CSV measurements and photo OCR). With
 * `holdAmbiguous`, a match that needs review (several athletes fit, or below 75 percent) comes back as a row error,
 * so the caller never writes to a guessed athlete.
 */
async function resolveImportAthlete(
  criteria: MatchingCriteria,
  organizationId: string | undefined,
  holdAmbiguous: boolean,
): Promise<{ matchResult: MatchResult; error?: string; foundByName: boolean }> {
  const { firstName, lastName } = criteria;
  const athletes = await storage.getAthletes({ search: `${firstName} ${lastName}`, organizationId });
  const matchResult = findBestAthleteMatch(criteria, athletes);
  const ambiguous = holdAmbiguous && matchResult.type !== 'none' &&
    (matchResult.requiresManualReview || matchResult.confidence < 75);
  return {
    matchResult,
    // True when the name search found someone, even too weak a match to name
    foundByName: athletes.length > 0,
    error: ambiguous
      ? `Ambiguous athlete match for ${firstName} ${lastName} (confidence: ${matchResult.confidence}%): resolve and re-import`
      : undefined,
  };
}

/**
 * Tenant-isolation guard for imports. A client-supplied organizationId must be
 * one the caller actually belongs to (site admins may target any organization).
 * Returns an error message when access is denied, or null when allowed. Callers
 * must run this BEFORE any read/preview or write scoped to that organization.
 */
async function checkImportOrgAccess(
  currentUser: { id: string; isSiteAdmin?: boolean } | undefined,
  organizationId: string | undefined,
): Promise<string | null> {
  if (!organizationId) return null;
  if (!currentUser?.id) return "User not authenticated";
  if (currentUser.isSiteAdmin) return null;
  const userOrgs = await storage.getUserOrganizations(currentUser.id);
  const allowed = userOrgs.some((o) => o.organizationId === organizationId);
  return allowed ? null : "You do not have access to import into this organization";
}

/**
 * The one organization an export or athlete import works on: the requested one, else the caller's first
 * membership. The caller needs a coach/org_admin role THERE (never the session role); a user without any
 * organization is refused instead of getting an unfiltered query. With `siteAdminMayOmit`, a site admin who names
 * no organization gets `organizationId: undefined`, meaning every organization.
 */
async function resolveStaffOrganization(
  currentUser: { id: string; isSiteAdmin?: boolean; role?: string },
  requested: unknown,
  siteAdminMayOmit: boolean,
): Promise<{ organizationId?: string; error?: string }> {
  // A repeated query param arrives as an array: only a plain string names an organization
  const requestedOrgId = typeof requested === 'string' && requested !== '' ? requested : undefined;
  if (!requestedOrgId && siteAdminMayOmit && isSiteAdmin(currentUser)) return { organizationId: undefined };
  const organizationId = requestedOrgId ?? (await storage.getUserOrganizations(currentUser.id))[0]?.organizationId;
  if (!organizationId) return { error: "An organization is required" };
  if (!isMeasurementWriterRole(await getOrgRole(currentUser, organizationId))) {
    return { error: "Only coaches and organization admins of this organization can do this" };
  }
  return { organizationId };
}

/**
 * After a weight or height measurement is created, sync the value to the user's profile.
 * Uses the measurement's unit to convert to the profile's storage format (lbs / inches).
 */
async function syncPhysicalMetricToProfile(
  userId: string,
  metricCode: string,
  value: number,
  unit: string,
): Promise<void> {
  if (!isFinite(value)) return;

  const code = metricCode.toUpperCase();
  const unitLower = (unit || '').toLowerCase();

  // Detect weight metrics — only trigger on metric codes that contain 'WEIGHT'
  if (code.includes('WEIGHT')) {
    let weightLbs: number;
    if (unitLower === 'kg') {
      weightLbs = value * 2.20462;
    } else if (unitLower === 'lbs' || unitLower === 'lb') {
      weightLbs = value;
    } else {
      console.warn(`[PROFILE SYNC] Unknown weight unit '${unit}' for ${metricCode} — skipping profile sync`);
      return;
    }
    await storage.updateUser(userId, { weight: Math.round(weightLbs) });
    return;
  }

  // Detect height metrics — only trigger on metric codes that contain 'HEIGHT'
  if (code.includes('HEIGHT')) {
    let heightIn: number;
    if (unitLower === 'cm') {
      heightIn = value / 2.54;
    } else if (unitLower === 'in' || unitLower === 'inches') {
      heightIn = value;
    } else {
      console.warn(`[PROFILE SYNC] Unknown height unit '${unit}' for ${metricCode} — skipping profile sync`);
      return;
    }
    await storage.updateUser(userId, { height: Math.round(heightIn) });
  }
}

// MeasurementFilters interface
interface MeasurementFilters {
  userId?: string;
  athleteId?: string;
  playerId?: string;
  teamIds?: string[];
  organizationId?: string;
  metric?: string;
  dateFrom?: string;
  dateTo?: string;
  birthYearFrom?: number;
  birthYearTo?: number;
  ageFrom?: number;
  ageTo?: number;
  search?: string;
  sport?: string;
  gender?: string;
  position?: string;
  includeUnverified?: boolean;
}

// Helper to get default unit for a metric
// DB-defined metric unit, else seconds
const getDefaultUnit = (metric: string, metricsMap?: Map<string, SiteMetric>): string => {
  if (metricsMap) {
    const siteMetric = metricsMap.get(metric.toUpperCase());
    if (siteMetric && siteMetric.unit !== null) return siteMetric.unit;
  }
  return 's'; // Default to seconds if metric not found
};

// Phone number validation function
const isValidPhoneNumber = (value: string): boolean => {
  // Remove all non-digit characters for validation
  const cleaned = value.replace(/\D/g, '');
  // Support various formats:
  // - US/Canada: 10 digits or 1 + 10 digits
  // - International: 7-15 digits, optionally starting with +
  // - Extensions are not supported in this simplified version
  return /^(\+?1?\d{10}|\+?\d{7,15})$/.test(cleaned) && cleaned.length >= 7 && cleaned.length <= 15;
};

// Smart data placement function - detects emails and phone numbers regardless of column
const smartPlaceContactData = (row: any): { emails: string[], phoneNumbers: string[], warnings: string[] } => {
  const emails: string[] = [];
  const phoneNumbers: string[] = [];
  const warnings: string[] = [];

  // Check all possible contact fields for smart detection
  const contactFields = ['emails', 'phoneNumbers', 'email', 'phone', 'contact', 'contactInfo'];

  contactFields.forEach(field => {
    if (row[field] && row[field].trim()) {
      const values = row[field].split(/[,;]/).map((v: string) => v.trim()).filter(Boolean);

      values.forEach((value: string) => {
        if (isValidEmail(value)) {
          if (!emails.includes(value)) {
            emails.push(value);
            if (field === 'phoneNumbers' || field === 'phone') {
              warnings.push(`Found email "${value}" in phone number field, moved to emails`);
            }
          }
        } else if (isValidPhoneNumber(value)) {
          if (!phoneNumbers.includes(value)) {
            phoneNumbers.push(value);
            if (field === 'emails' || field === 'email') {
              warnings.push(`Found phone number "${value}" in email field, moved to phone numbers`);
            }
          }
        } else if (value.length > 0) {
          // If it's not empty but doesn't match either format, warn about it
          warnings.push(`Unrecognized contact format: "${value}" in ${field} field`);
        }
      });
    }
  });

  return { emails, phoneNumbers, warnings };
};

// Rate limiting for upload endpoints
const uploadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  limit: parseInt(process.env.UPLOAD_RATE_LIMIT || '20'),
  message: { message: "Too many upload requests, please try again later." },
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skip: (req) => shouldSkipRateLimiting(req, 'upload'),
});

// SECURITY: Configure multer for CSV file uploads with strict validation
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: parseInt(process.env.MAX_CSV_FILE_SIZE || '5242880'), // Default 5MB (5 * 1024 * 1024)
    files: 1, // Only allow single file uploads
  },
  fileFilter: (req, file, cb) => {
    // SECURITY: Strict file type validation - check both MIME type and extension
    const allowedMimeTypes = ['text/csv', 'application/csv', 'text/plain'];
    const hasValidMime = allowedMimeTypes.includes(file.mimetype);
    const hasValidExtension = file.originalname.toLowerCase().endsWith('.csv');

    if (hasValidMime && hasValidExtension) {
      cb(null, true);
    } else {
      cb(new Error('Invalid file type. Only CSV files are allowed.'));
    }
  }
});
// NOTE: For production deployments, consider adding virus scanning middleware
// (e.g., ClamAV integration) before processing uploaded files

// SECURITY: Configure multer for image uploads (OCR) with strict validation
const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: parseInt(process.env.MAX_IMAGE_FILE_SIZE || '10485760'), // Default 10MB (10 * 1024 * 1024)
    files: 1, // Only allow single file uploads
  },
  fileFilter: (req, file, cb) => {
    // SECURITY: Strict file type validation for images and PDFs
    const allowedMimes = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'application/pdf'];
    const allowedExtensions = ['.jpg', '.jpeg', '.png', '.webp', '.pdf'];
    const fileExtension = file.originalname.toLowerCase().match(/\.[^.]*$/)?.[0] || '';

    const hasValidMime = allowedMimes.includes(file.mimetype);
    const hasValidExtension = allowedExtensions.includes(fileExtension);

    if (hasValidMime && hasValidExtension) {
      cb(null, true);
    } else {
      cb(new Error('Invalid file type. Only image files (JPG, PNG, WebP) and PDF files are allowed.'));
    }
  }
});

const OCR_505_NEUTRAL_METRIC = 'AGILITY_505_UNRESOLVED';

export function registerImportExportRoutes(app: Express) {
  // Photo OCR upload route (must come before generic import route)
  app.post("/api/import/photo", uploadLimiter, requireAuth, imageUpload.single('file'), async (req, res) => {
    try {
      const currentUser = req.session.user;
      const file = req.file;

      if (!currentUser?.id) {
        return res.status(401).json({ message: "User not authenticated" });
      }

      if (!file) {
        return res.status(400).json({ message: "No image file uploaded" });
      }

      // Parse import options
      const optionsJson = req.body.options;
      let options;
      try {
        options = optionsJson ? JSON.parse(optionsJson) : {
          measurementMode: 'match_only',
          teamHandling: 'auto_create_confirm',
          organizationId: undefined
        };
      } catch (error) {
        console.error('JSON parse error for import options:', error);
        return res.status(400).json({ message: "Invalid options JSON format" });
      }

      const measurementMode = options.measurementMode || 'match_only';
      const teamHandling = options.teamHandling || 'auto_create_confirm';

      // AM-FEAT-016: 5-0-5 protocol (meters or yards). Optional unless the photo contains a
      // 5-0-5 reading (then 422 below, before anything is saved). A supplied but invalid value is a 400.
      const protocol505 = options.protocol505;
      if (protocol505 !== undefined && protocol505 !== 'M' && protocol505 !== 'YD') {
        return res.status(400).json({ message: "Invalid protocol505: must be 'M' or 'YD'" });
      }

      // AM-FEAT-017: run-in distance (5|10|15|20|30 yd) for 10-yard fly readings. Same contract as protocol505:
      // optional unless the photo has a fly reading (422 below), a supplied but invalid value is a 400.
      const flyRunIn = parseFlyRunInChoice(options.flyRunIn);
      if (options.flyRunIn !== undefined && flyRunIn === undefined) {
        return res.status(400).json({ message: "Invalid flyRunIn: must be 5, 10, 15, 20 or 30 (yards)" });
      }

      // Tenant isolation: reject a client-supplied organizationId the caller
      // does not belong to before any org-scoped read or write.
      const photoOrgAccessError = await checkImportOrgAccess(currentUser, options.organizationId);
      if (photoOrgAccessError) {
        return res.status(403).json({ message: photoOrgAccessError });
      }

      // Athlete lookup and creation are scoped to one organization: the validated
      // client-supplied one, else the caller's first membership (same default as CSV import).
      let photoOrganizationId: string | undefined = options.organizationId;
      if (!photoOrganizationId) {
        const photoUserOrgs = await storage.getUserOrganizations(currentUser.id);
        photoOrganizationId = photoUserOrgs[0]?.organizationId;
      }
      if (!photoOrganizationId) {
        return res.status(400).json({ message: "An organization is required to import measurements from a photo" });
      }

      // SECURITY (issue #514): the caller's role in the organization being imported into decides, not the
      // session role (their role in their first organization). Only a coach / org_admin there, or a site
      // admin, may import; this also stops guest and parent members, which the old athlete-only check let through.
      const photoRole = await getOrgRole(currentUser, photoOrganizationId);
      if (!isMeasurementWriterRole(photoRole)) {
        return res.status(403).json({
          message: photoRole === 'athlete' ? "Athletes cannot import measurement data" : "Your role cannot import measurement data"
        });
      }

      // Debug logging removed for production: Processing OCR for file

      // Extract text and data using OCR
      const ocrResult = await ocrService.extractTextFromImage(file.buffer);

      // Debug logging removed for production: OCR completed with confidence and extracted measurements

      // All-or-nothing: a 5-0-5 reading needs the protocol and a 10-yard fly reading needs its run-in. Reject the
      // whole photo BEFORE any athlete lookup/creation or measurement write, so a retry can never duplicate data.
      // ONE 422 lists every missing choice (each retry re-runs OCR): `code` stays the first missing one for older
      // clients, `required` names them all.
      const required: OcrRequiredChoice[] = [];
      if (!protocol505 && ocrResult.extractedData.some(d => d.metric === OCR_505_NEUTRAL_METRIC)) {
        required.push('protocol505');
      }
      if (flyRunIn === undefined && ocrResult.extractedData.some(d => d.metric === OCR_FLY10_NEUTRAL_METRIC)) {
        required.push('flyRunIn');
      }
      if (required.length > 0) {
        return res.status(422).json(
          required[0] === 'protocol505'
            ? { message: OCR_REQUIRED_CHOICE_MESSAGES.protocol505, code: 'PROTOCOL_505_REQUIRED', required }
            : { message: OCR_REQUIRED_CHOICE_MESSAGES.flyRunIn, code: 'FLY10_RUN_IN_REQUIRED', required }
        );
      }

      // The protocol is known here (guard above), so the neutral 5-0-5 token resolves to a concrete code and can
      // never reach storage or a response. One function for the prefetch below and the row loop, so the metric
      // that is looked up is always the metric that is written.
      const resolveOcrMetric = (metric: string | undefined): string | undefined =>
        metric === OCR_505_NEUTRAL_METRIC
          ? (protocol505 === 'M' ? 'AGILITY_505_M' : 'AGILITY_505_YD')
          : metric === OCR_FLY10_NEUTRAL_METRIC
            ? FLY10_CODE_BY_RUN_IN_YD[flyRunIn!] // defined: the 422 above rejects a neutral fly row without it
            : metric;

      // Looked up once for the whole photo, not once per extracted row (issue #527)
      const photoMetricConfigs = await storage.getMetricWriteConfigs([
        ...new Set(
          ocrResult.extractedData
            .map(d => resolveOcrMetric(d.metric))
            .filter((m): m is string => typeof m === 'string' && m !== '')
        ),
      ]);
      const photoSubmitter = (await storage.getActiveUserById(currentUser.id)) ?? null;

      // Convert extracted data to the same format as CSV import
      const processedData: any[] = [];
      const errors: any[] = [];
      const warnings: string[] = [...ocrResult.warnings];
      const createdAthletes: any[] = [];

      for (let i = 0; i < ocrResult.extractedData.length; i++) {
        const raw = ocrResult.extractedData[i];
        const rowNum = i + 1;
        const extracted = { ...raw, metric: resolveOcrMetric(raw.metric) };
        // The athlete this row auto-created, until its measurement is saved (rolled back if the row fails)
        let rowAutoCreated: { id: string; name: string } | null = null;

        try {
          if (!extracted.firstName || !extracted.lastName || !extracted.metric || !extracted.value) {
            errors.push({
              row: rowNum,
              error: `Incomplete data: ${extracted.rawText}`,
              data: extracted
            });
            continue;
          }

          // Validate and clean the measurement value
          const numericValue = parseImportValue(extracted.value);
          if (numericValue === null || numericValue <= 0) {
            errors.push({
              row: rowNum,
              error: `Invalid measurement value: ${extracted.value}`,
              data: extracted
            });
            continue;
          }

          // Only coaches and admins may enter MQ scores; checked before any athlete matching/creation
          assertCanEnterMetric(photoRole, extracted.metric);

          // Find or create the athlete
          const { matchResult, error: matchError, foundByName } = await resolveImportAthlete(
            { firstName: extracted.firstName, lastName: extracted.lastName },
            photoOrganizationId,
            true,
          );
          if (matchError) {
            errors.push({ row: rowNum, error: matchError, data: extracted });
            continue;
          }
          // Never create a second athlete beside a similar name: a person decides
          if (matchResult.type === 'none' && measurementMode === 'create_athletes' && foundByName) {
            errors.push({ row: rowNum, error: `Ambiguous athlete match for ${extracted.firstName} ${extracted.lastName}: similar names exist, resolve and re-import`, data: extracted });
            continue;
          }

          let userId: string;
          const match = matchResult.candidate;

          if (match) {
            userId = match.id;
            if (matchResult.confidence < 90) {
              warnings.push(`${extracted.firstName} ${extracted.lastName} matched to ${match.firstName} ${match.lastName} (confidence: ${matchResult.confidence}%)`);
            }
          } else {
            // No match found - check if we should create
            if (measurementMode === 'create_athletes') {
              // Create the athlete (OCR doesn't extract team info currently)
              const newAthlete = await storage.createUser({
                firstName: extracted.firstName!,
                lastName: extracted.lastName!,
                emails: [`${extracted.firstName?.toLowerCase()}.${extracted.lastName?.toLowerCase()}@ocr-import.local`],
                username: `${extracted.firstName?.toLowerCase()}_${extracted.lastName?.toLowerCase()}_${Date.now()}`,
                role: 'athlete' as const,
                password: 'INVITATION_PENDING',
                isActive: false
              });

              userId = newAthlete.id;
              rowAutoCreated = { id: newAthlete.id, name: `${newAthlete.firstName} ${newAthlete.lastName}` };

              // Add to the selected organization so a repeat import finds this athlete
              try {
                await storage.addUserToOrganization(userId, photoOrganizationId, 'athlete');
              } catch (error) {
                console.warn(`Could not add athlete ${userId} to organization ${photoOrganizationId}:`, error);
              }
            } else {
              // Match-only mode - error if not found
              errors.push({
                row: rowNum,
                error: `Athlete not found: ${extracted.firstName} ${extracted.lastName}. Enable "Create athletes if needed" to auto-create.`,
                data: extracted
              });
              continue;
            }
          }

          // Calculate age if not provided
          let age = extracted.age ? parseInt(extracted.age) : undefined;
          if (!age && extracted.date) {
            const user = await storage.getUser(userId);
            if (user?.birthDate) {
              const measurementDate = new Date(extracted.date);
              const birthDate = new Date(user.birthDate);
              age = measurementDate.getFullYear() - birthDate.getFullYear();
              if (measurementDate < new Date(measurementDate.getFullYear(), birthDate.getMonth(), birthDate.getDate())) {
                age -= 1;
              }
            }
          }

          // Use current date if no date extracted
          const measurementDate = extracted.date || new Date().toISOString().split('T')[0];

          // Create measurement data
          const measurementData = {
            userId: userId,
            date: measurementDate,
            metric: extracted.metric,
            value: numericValue,
            age: age || 18, // Default age if we can't determine it
            notes: `OCR Import - Raw: ${extracted.rawText} (Confidence: ${extracted.confidence}%)`
          };

          // Create the measurement
          const measurement = await storage.createMeasurement(measurementData, currentUser.id, undefined, {
            submitterRole: photoRole,
            authorizedOrganizationId: photoOrganizationId,
            metricConfig: photoMetricConfigs.get(extracted.metric as string),
            submitter: photoSubmitter,
          });

          // The athlete auto-created for this row now has its measurement: keep it and report it
          if (rowAutoCreated) {
            createdAthletes.push(rowAutoCreated);
            rowAutoCreated = null;
          }

          // DERIVED METRICS: Trigger automatic calculation of derived metrics
          try {
            const calculator = new DerivedMetricCalculator(db);
            await calculator.processNewMeasurement(measurement, {
              event: 'bulk_import',
              userId: currentUser.id,
              sourceMeasurementId: measurement.id,
            });
          } catch (derivedError) {
            console.warn(`[OCR IMPORT] Derived metric calculation failed for measurement ${measurement.id}:`, derivedError);
          }

          // PROFILE SYNC: Update user profile weight/height when physical metrics are imported
          try {
            await syncPhysicalMetricToProfile(
              userId,
              measurement.metric,
              parseFloat(measurement.value),
              measurement.units || '',
            );
          } catch (syncError) {
            console.warn(`[OCR IMPORT] Profile sync failed for measurement ${measurement.id}:`, syncError);
          }

          processedData.push({
            measurement,
            athlete: `${extracted.firstName} ${extracted.lastName}`,
            rawText: extracted.rawText,
            confidence: extracted.confidence
          });

        } catch (error) {
          // The row failed after its athlete was auto-created: do not leave an orphan behind
          if (rowAutoCreated) {
            await removeAutoCreatedAthlete(rowAutoCreated.id);
          }
          if (error instanceof MovementQualityPermissionError) {
            errors.push({ row: rowNum, error: error.message, data: extracted });
            continue;
          }
          console.error(`Error processing measurement ${rowNum}:`, error);
          errors.push({
            row: rowNum,
            error: `Processing failed: ${error}`,
            data: extracted
          });
        }
      }

      res.json({
        success: true,
        message: `OCR processing completed`,
        results: {
          totalExtracted: ocrResult.extractedData.length,
          successful: processedData.length,
          failed: errors.length,
          ocrConfidence: ocrResult.confidence,
          extractedText: ocrResult.text,
          processedData,
          errors,
          warnings,
          createdAthletes: createdAthletes.length > 0 ? createdAthletes : undefined
        }
      });

    } catch (error) {
      console.error("Photo OCR import error:", error);
      res.status(500).json({
        message: "Failed to process image",
        error: error instanceof Error ? error.message : String(error)
      });
    }
  });

  // Import routes

  // Parse CSV and return headers with suggested mappings
  app.post("/api/import/parse-csv", uploadLimiter, requireAuth, upload.single('file'), async (req, res) => {
    try {
      const { type } = req.body;
      const file = req.file;

      if (!file) {
        return res.status(400).json({ message: "No file uploaded" });
      }

      // Parse CSV headers
      const csvText = file.buffer.toString('utf-8');
      const lines = csvText.split('\n').filter(line => line.trim());

      if (lines.length === 0) {
        return res.status(400).json({ message: "CSV file is empty" });
      }

      const headers = lines[0].split(',').map(h => h.trim().replace(/^"|"$/g, ''));

      // Parse first 20 rows for preview
      const rows: any[] = [];
      const maxPreviewRows = Math.min(20, lines.length - 1);

      for (let i = 1; i <= maxPreviewRows; i++) {
        const values = lines[i].split(',').map(v => v.trim().replace(/^"|"$/g, ''));
        const row: any = {};
        headers.forEach((header, index) => {
          row[header] = values[index] || '';
        });
        rows.push(row);
      }

      // Auto-detect column mappings
      const systemFields = type === 'athletes'
        ? ['firstName', 'lastName', 'birthDate', 'birthYear', 'graduationYear', 'gender', 'emails', 'phoneNumbers', 'sports', 'position', 'height', 'weight', 'school', 'teamName']
        : ['firstName', 'lastName', 'teamName', 'date', 'age', 'metric', 'value', 'units', 'flyInDistance', 'notes', 'gender'];

      const suggestedMappings: any[] = [];

      // Simple auto-detection based on column name similarity
      headers.forEach(csvColumn => {
        const normalized = csvColumn.toLowerCase().replace(/[\s_-]/g, '');

        for (const systemField of systemFields) {
          const normalizedSystem = systemField.toLowerCase().replace(/[\s_-]/g, '');

          if (normalized === normalizedSystem ||
              normalized.includes(normalizedSystem) ||
              normalizedSystem.includes(normalized)) {
            suggestedMappings.push({
              csvColumn,
              systemField,
              isRequired: ['firstName', 'lastName', 'date', 'metric', 'value'].includes(systemField),
              autoDetected: true
            });
            break;
          }
        }
      });

      res.json({
        headers,
        rows,
        suggestedMappings
      });
    } catch (error) {
      console.error('CSV parse error:', error);
      res.status(500).json({ message: "Failed to parse CSV", error: error instanceof Error ? error.message : 'Unknown error' });
    }
  });

  app.post("/api/import/:type", uploadLimiter, requireAuth, upload.single('file'), async (req, res) => {
    try {
      const { type } = req.params;
      const { createMissing, teamId, preview, confirmData, options: optionsJson } = req.body;
      const file = req.file;

      if (!file) {
        return res.status(400).json({ message: "No file uploaded" });
      }

      if (type !== 'athletes' && type !== 'measurements') {
        return res.status(400).json({ message: "Invalid import type. Use 'athletes' or 'measurements'" });
      }

      // SECURITY: Measurement import is limited to coach, org_admin and site_admin (matches /api/import/photo).
      // A user needs that role in at least one organization to get here; which organization a row is written
      // to, and whether the role there is enough, is decided per row from the role in THAT organization
      // (issue #514), not from session.user.role (their role in their first organization).
      if (type === 'measurements') {
        if (!req.session.user?.id) {
          return res.status(401).json({ message: "User not authenticated" });
        }
        if (!isSiteAdmin(req.session.user)) {
          const importMemberships = (await storage.getUserOrganizations(req.session.user.id)) ?? [];
          if (!importMemberships.some((m: any) => m.role === 'coach' || m.role === 'org_admin')) {
            return res.status(403).json({ message: "Your role cannot import measurement data" });
          }
        }
      }

      // Parse import options
      let options;
      try {
        options = optionsJson ? JSON.parse(optionsJson) : {
          athleteMode: 'smart_import',
          measurementMode: 'match_only',
          teamHandling: 'auto_create_confirm',
          updateExisting: true,
          skipDuplicates: false
        };
      } catch (error) {
        console.error('JSON parse error for CSV import options:', error);
        return res.status(400).json({ message: "Invalid options JSON format" });
      }

      // The manual review queue was removed; stale clients must not fall through to a direct import.
      if (options.measurementMode === 'review_all' || options.measurementMode === 'review_low_confidence') {
        return res.status(400).json({ message: `Import mode '${options.measurementMode}' is no longer supported: the manual review queue was removed. Use 'match_only' or 'create_athletes'.` });
      }

      // Tenant isolation: reject a client-supplied organizationId the caller
      // does not belong to before any org-scoped read/preview or write.
      const importOrgAccessError = await checkImportOrgAccess(req.session.user, options.organizationId);
      if (importOrgAccessError) {
        return res.status(403).json({ message: importOrgAccessError });
      }

      // The athlete import (preview included) matches, updates and assigns teams in ONE organization, where the
      // caller must be coach/org_admin. Resolved before anything is read or written.
      let athleteImportOrgId: string | undefined;
      if (type === 'athletes') {
        const scope = await resolveStaffOrganization(req.session.user!, options.organizationId, false);
        if (scope.error) {
          return res.status(403).json({ message: scope.error });
        }
        athleteImportOrgId = scope.organizationId;
      }

      const results: any[] = [];
      const errors: any[] = [];
      const warnings: any[] = [];
      let totalRows = 0;
      let createdCount = 0;
      let updatedCount = 0;
      let matchedCount = 0;
      let skippedCount = 0;

      // Track created teams and athletes
      const createdTeams = new Map<string, { id: string, name: string, athleteCount: number }>();
      const createdAthletes: Array<{ id: string, name: string }> = [];

      // Parse CSV data
      const csvData: any[] = [];
      const csvText = file.buffer.toString('utf-8');

      // Split CSV into lines and parse
      const lines = csvText.split('\n').filter(line => line.trim());
      if (lines.length === 0) {
        return res.status(400).json({ message: "CSV file is empty" });
      }

      // SECURITY: Enforce row limit to prevent memory exhaustion
      const MAX_CSV_ROWS = parseInt(process.env.MAX_CSV_ROWS || '10000');
      if (lines.length - 1 > MAX_CSV_ROWS) {
        return res.status(400).json({
          message: `CSV file exceeds maximum row limit. Maximum ${MAX_CSV_ROWS} rows allowed, but file contains ${lines.length - 1} data rows.`
        });
      }

      const headers = lines[0].split(',').map(h => h.trim().replace(/^"|"$/g, ''));

      for (let i = 1; i < lines.length; i++) {
        const values = lines[i].split(',').map(v => v.trim().replace(/^"|"$/g, ''));
        const row: any = {};
        headers.forEach((header, index) => {
          // Apply sanitization to prevent CSV formula injection
          row[header] = sanitizeCSVValue(values[index] || '');
        });
        csvData.push(row);
        totalRows++;
      }

      // Preview mode: analyze teams and return preview data
      if (preview === 'true' && type === 'athletes') {
        const teamMap = new Map<string, { athleteNames: string[], athleteCount: number }>();

        // Extract team information from CSV
        for (const row of csvData) {
          const { firstName, lastName, teamName } = row;
          if (teamName && teamName.trim()) {
            const normalizedTeamName = teamName.trim();
            if (!teamMap.has(normalizedTeamName)) {
              teamMap.set(normalizedTeamName, { athleteNames: [], athleteCount: 0 });
            }
            const teamInfo = teamMap.get(normalizedTeamName)!;
            teamInfo.athleteNames.push(`${firstName} ${lastName}`);
            teamInfo.athleteCount++;
          }
        }

        // Check which teams exist in the import organization
        const allTeams = await storage.getTeams(athleteImportOrgId);
        const missingTeams: any[] = [];

        for (const [teamName, info] of teamMap.entries()) {
          const existingTeam = allTeams.find(t =>
            t.name?.toLowerCase().trim() === teamName.toLowerCase().trim()
          );

          if (!existingTeam) {
            missingTeams.push({
              teamName,
              exists: false,
              athleteCount: info.athleteCount,
              athleteNames: info.athleteNames
            });
          }
        }

        return res.json({
          type: 'athletes',
          totalRows,
          missingTeams,
          previewData: csvData,
          requiresConfirmation: missingTeams.length > 0
        });
      }

      if (type === 'athletes') {
        // PERFORMANCE: Pre-load all athletes to avoid N+1 query problem
        // Instead of querying database for each CSV row, load all athletes once and use in-memory lookup
        const organizationId = athleteImportOrgId!;
        // The legacy body teamId must be a team of the import organization
        const legacyTeamId: string | undefined = teamId || undefined;
        if (legacyTeamId && !(await storage.getTeams(organizationId)).some(t => t.id === legacyTeamId)) {
          return res.status(403).json({ message: "The selected team is not in this organization" });
        }
        const allAthletes = await storage.getAthletes({ organizationId });

        // Create fast lookup map: "firstname:lastname" => athlete
        const athleteMap = new Map(
          allAthletes.map(a => [
            `${a.firstName.toLowerCase()}:${a.lastName.toLowerCase()}`,
            a
          ])
        );

        // Load validation context for sports and position validation
        const validationContext = await importValidationService.loadValidationContext();

        // Process athletes import
        for (let i = 0; i < csvData.length; i++) {
          const row = csvData[i];
          const rowNum = i + 2; // Account for header row
          try {
            const { firstName, lastName, birthDate, birthYear, graduationYear, emails, phoneNumbers, sports, position, height, weight, school, teamName, gender } = row;

            if (!firstName || !lastName) {
              errors.push({ row: rowNum, error: "First name and last name are required" });
              continue;
            }

            // REQUIRE team assignment in CSV
            if (!teamName || !teamName.trim()) {
              errors.push({ row: rowNum, error: `Team name is required for ${firstName} ${lastName}. All athletes must be assigned to a team.` });
              continue;
            }

            // Validate gender field if provided
            let validatedGender: string | undefined;
            if (gender && gender.trim()) {
              const trimmedGender = gender.trim();
              if (['Male', 'Female', 'Not Specified'].includes(trimmedGender)) {
                validatedGender = trimmedGender;
              } else {
                warnings.push({
                  row: `Row ${rowNum} (${firstName} ${lastName})`,
                  warning: `Invalid gender value '${trimmedGender}'. Using 'Not Specified' instead. Valid values: Male, Female, Not Specified`
                });
                validatedGender = 'Not Specified';
              }
            }

            // Smart contact data detection and placement
            const contactData = smartPlaceContactData(row);
            const emailArray = contactData.emails;
            const phoneArray = contactData.phoneNumbers;

            // Add any warnings to import results for user feedback
            if (contactData.warnings.length > 0) {
              contactData.warnings.forEach(warning => {
                warnings.push({
                  row: `Row ${rowNum} (${firstName} ${lastName})`,
                  warning: warning
                });
              });
            }

            // Validate and filter sports
            const sportsInput = sports ? sports.split(';').map((s: string) => s.trim()).filter(Boolean) : [];
            const validatedSports: string[] = [];

            for (const sportCode of sportsInput) {
              const validationResult = importValidationService.validateSportCode(sportCode, validationContext);

              if (validationResult.valid && validationResult.value) {
                validatedSports.push(validationResult.value.code);
              } else if (validationResult.warning) {
                warnings.push({
                  row: `Row ${rowNum} (${firstName} ${lastName})`,
                  warning: validationResult.warning
                });
              }
            }

            const sportsArray = validatedSports;

            // Validate position against athlete's sports
            let validatedPosition: string | undefined;

            if (position && position.trim()) {
              if (validatedSports.length === 0) {
                warnings.push({
                  row: `Row ${rowNum} (${firstName} ${lastName})`,
                  warning: `Position '${position}' cannot be assigned without valid sports`
                });
              } else {
                let positionValid = false;

                // Check if position is valid for ANY of the athlete's sports
                for (const sportCode of validatedSports) {
                  const positionResult = importValidationService.validatePositionCode(
                    sportCode,
                    position,
                    validationContext
                  );

                  if (positionResult.valid && positionResult.value) {
                    validatedPosition = positionResult.value.code;
                    positionValid = true;
                    break;
                  }
                }

                // If position not valid for any sport, generate warning
                if (!positionValid) {
                  warnings.push({
                    row: `Row ${rowNum} (${firstName} ${lastName})`,
                    warning: `Position '${position}' is not valid for athlete's sports (${validatedSports.join(', ')})`
                  });
                }
              }
            }

            // Generate username
            const baseUsername = `${firstName.toLowerCase()}${lastName.toLowerCase()}`.replace(/[^a-z0-9]/g, '');
            let username = baseUsername;
            let counter = 1;
            while (await storage.getUserByUsername(username)) {
              username = `${baseUsername}${counter}`;
              counter++;
            }

            const athleteData = {
              username,
              firstName,
              lastName,
              emails: emailArray.length > 0 ? emailArray : [`${username}@temp.local`],
              phoneNumbers: phoneArray,
              birthDate: birthDate || undefined,
              birthYear: birthYear && !isNaN(parseInt(birthYear)) ? parseInt(birthYear) : (birthDate ? new Date(birthDate).getFullYear() : undefined),
              graduationYear: graduationYear && !isNaN(parseInt(graduationYear)) ? parseInt(graduationYear) : undefined,
              sports: sportsArray,
              positions: validatedPosition ? [validatedPosition] : undefined,
              height: height && !isNaN(parseInt(height)) ? parseInt(height) : undefined,
              weight: weight && !isNaN(parseInt(weight)) ? parseInt(weight) : undefined,
              school: school || undefined,
              gender: validatedGender,
              password: 'INVITATION_PENDING', // Inactive until invited
              isActive: false,
              role: "athlete"
            };

            // Handle team resolution
            let targetTeamId: string | undefined = legacyTeamId; // Legacy default

            if (teamName && teamName.trim()) {
              const normalizedTeamName = teamName.trim();
              const allTeams = await storage.getTeams(organizationId);
              let team = allTeams.find(t =>
                t.name?.toLowerCase().trim() === normalizedTeamName.toLowerCase().trim()
              );

              // Handle team creation based on teamHandling mode
              if (!team) {
                if (options.teamHandling === 'auto_create_silent' ||
                    (options.teamHandling === 'auto_create_confirm' && confirmData)) {
                  // Create team automatically
                  if (organizationId) {
                    // SECURITY: Verify user has permission to create teams in this organization
                    const currentUser = req.session.user!;
                    const userIsSiteAdmin = isSiteAdmin(currentUser);

                    if (!userIsSiteAdmin) {
                      // Check if user belongs to the target organization AND has proper role
                      const userOrgs = await storage.getUserOrganizations(currentUser.id);
                      const orgMembership = userOrgs.find(org => org.organizationId === organizationId);

                      if (!orgMembership) {
                        errors.push({
                          row: rowNum,
                          error: `Unauthorized: Cannot create team "${normalizedTeamName}". User does not belong to this organization.`
                        });
                        continue;
                      }

                      // SECURITY: Only org_admin and coach roles can create teams
                      if (!['org_admin', 'coach'].includes(orgMembership.role)) {
                        errors.push({
                          row: rowNum,
                          error: `Unauthorized: Role '${orgMembership.role}' cannot create teams. Only organization admins and coaches can create teams.`
                        });
                        continue;
                      }
                    }

                    // CONCURRENCY: Handle race condition where another request creates the same team
                    try {
                      const newTeam = await storage.createTeam({
                        organizationId,
                        name: normalizedTeamName,
                        level: undefined,
                        notes: 'Auto-created during athlete import'
                      });
                      team = newTeam as any;

                      if (!createdTeams.has(normalizedTeamName)) {
                        createdTeams.set(normalizedTeamName, {
                          id: newTeam.id,
                          name: newTeam.name,
                          athleteCount: 0
                        });
                      }
                      createdTeams.get(normalizedTeamName)!.athleteCount++;
                    } catch (createError: any) {
                      // Check if this is a unique constraint violation (team was created by concurrent request).
                      // drizzle-orm >=0.44 wraps driver errors in DrizzleQueryError, moving the
                      // original PostgreSQL error (with .code) onto .cause.
                      const pgCode = getPgErrorCode(createError);
                      if (pgCode === PG_UNIQUE_VIOLATION || createError.message?.includes('unique')) {
                        // Re-fetch the team that was just created by another request
                        const allTeams = await storage.getTeams();
                        team = allTeams.find(t =>
                          t.name?.toLowerCase().trim() === normalizedTeamName.toLowerCase().trim() &&
                          t.organization?.id === organizationId
                        );

                        if (!team) {
                          // Team should exist but wasn't found - this is unexpected
                          errors.push({
                            row: rowNum,
                            error: `Failed to create or find team "${normalizedTeamName}" after concurrent creation attempt`
                          });
                          continue;
                        }
                      } else {
                        // Different error - rethrow
                        throw createError;
                      }
                    }
                  }
                } else if (options.teamHandling === 'require_existing') {
                  errors.push({ row: rowNum, error: `Team "${normalizedTeamName}" does not exist and team creation is disabled` });
                  continue;
                }
                // For 'leave_teamless', team remains undefined
              }

              if (team) {
                targetTeamId = team.id;
              }
            }

            // Mode-specific athlete handling
            let athlete;
            let action: string;
            // The row as stored, when staff wrote it (not the importer's own row)
            let staffWritten: User | undefined;
            const athleteMode = options.athleteMode || 'smart_import';

            if (athleteMode === 'create_only') {
              // Always create new athlete, never match
              athlete = staffWritten = await storage.createUser(athleteData as any);
              action = 'created';
              createdAthletes.push({
                id: athlete.id,
                name: `${athlete.firstName} ${athlete.lastName}`
              });

            } else {
              // PERFORMANCE: Use pre-loaded athlete map instead of database query
              const lookupKey = `${firstName.toLowerCase()}:${lastName.toLowerCase()}`;
              const matchedAthlete = athleteMap.get(lookupKey);

              if (matchedAthlete) {
                // Found existing athlete
                athlete = matchedAthlete;

                if (athleteMode === 'smart_import' || athleteMode === 'match_and_update') {
                  // Update athlete info
                  if (options.updateExisting !== false) {
                    // The importer's own row (also while impersonating): a minor cannot change their birth date this way either
                    const isOwnRow = [req.session.user!.id, req.session.originalUser?.id].includes(athlete.id);
                    const birthDateLocked = isOwnRow && !!athleteData.birthDate
                      && isOwnBirthDateLocked(athlete, athleteData.birthDate);
                    if (birthDateLocked) {
                      warnings.push({
                        row: `Row ${rowNum} (${firstName} ${lastName})`,
                        warning: `Birth date not changed. ${OWN_BIRTH_DATE_LOCKED_MESSAGE}`
                      });
                    }
                    const saved = await storage.updateUser(athlete.id, {
                      birthDate: birthDateLocked ? undefined : athleteData.birthDate,
                      birthYear: birthDateLocked ? undefined : athleteData.birthYear,
                      graduationYear: athleteData.graduationYear,
                      sports: athleteData.sports,
                      height: athleteData.height,
                      weight: athleteData.weight,
                      school: athleteData.school,
                      gender: athleteData.gender
                    } as any);
                    if (!isOwnRow) staffWritten = saved;
                    action = 'updated';
                  } else {
                    action = 'matched';
                  }
                } else {
                  // match_only mode - just match without updating
                  action = 'matched';
                }

              } else {
                // No existing athlete found
                if (athleteMode === 'smart_import' || athleteMode === 'create_only') {
                  // Create new athlete for smart_import and create_only modes
                  athlete = staffWritten = await storage.createUser(athleteData as any);
                  action = 'created';
                  createdAthletes.push({
                    id: athlete.id,
                    name: `${athlete.firstName} ${athlete.lastName}`
                  });

                  // PERFORMANCE: Add newly created athlete to map for future lookups in this import
                  const newAthleteKey = `${athlete.firstName.toLowerCase()}:${athlete.lastName.toLowerCase()}`;
                  athleteMap.set(newAthleteKey, { ...athlete, teams: [] });
                } else {
                  // match_and_update or match_only - error if not found
                  errors.push({ row: rowNum, error: `Athlete ${firstName} ${lastName} not found (mode: ${athleteMode})` });
                  continue;
                }
              }
            }

            // The minor flag follows a date entered by staff, read back because the CSV may use another date format
            if (staffWritten && athleteData.birthDate) {
              const isMinor = isUnderAgeOrUnknownDob(staffWritten.birthDate, MINOR_AGE_THRESHOLD);
              if (staffWritten.isMinor !== isMinor) await storage.updateUser(staffWritten.id, { isMinor });
            }

            // Add athlete to organization first (if we have one)
            if (athlete && organizationId && action === 'created') {
              try {
                await storage.addUserToOrganization(athlete.id, organizationId, 'athlete');
              } catch (error) {
                // Organization membership might already exist, that's okay
                console.warn(`Could not add athlete ${athlete.id} to organization ${organizationId}:`, error);
              }

              // Auto-link athlete to global athlete identity if they have a real email
              if (athlete.emails?.[0]) {
                try {
                  await globalAthleteService.linkAthleteByEmail(athlete.id, athlete.emails[0]);
                } catch (error) {
                  // Don't fail the import - linking is a non-critical enhancement
                  console.warn(`[CSV IMPORT] Failed to auto-link athlete ${athlete.id} to global identity:`, error);
                }
              }
            }

            // Add to team if specified
            if (targetTeamId && athlete) {
              try {
                await storage.addUserToTeam(athlete.id, targetTeamId);
              } catch (error) {
                // Team membership might already exist, that's okay
                console.warn(`Could not add athlete ${athlete.id} to team ${targetTeamId}:`, error);
              }
            }

            results.push({
              action,
              athlete: {
                id: athlete.id,
                name: `${athlete.firstName} ${athlete.lastName}`,
                username: athlete.username
              }
            });
          } catch (error) {
            console.error('Error processing athlete row:', error);
            errors.push({ row: rowNum, error: error instanceof Error ? error.message : 'Unknown error' });
          }
        }
      } else if (type === 'measurements') {
        // Load validation context for metric validation
        const validationContext = await importValidationService.loadValidationContext();

        // PERFORMANCE: Load teams once before the loop to avoid N+1 queries.
        // Tenant isolation: a non-site-admin may only match teams within their
        // own organizations, so a team name cannot resolve to another tenant's
        // team (which would attribute measurements to the wrong organization).
        const measurementImportUser = req.session.user;
        if (!measurementImportUser?.id) {
          return res.status(401).json({ message: "User not authenticated" });
        }
        let allTeamsForMeasurements = await storage.getTeams();
        if (!measurementImportUser.isSiteAdmin) {
          const callerOrgIds = new Set(
            (await storage.getUserOrganizations(measurementImportUser.id)).map((o) => o.organizationId)
          );
          allTeamsForMeasurements = allTeamsForMeasurements.filter(
            (t) => t.organization?.id && callerOrgIds.has(t.organization.id)
          );
        }

        // Looked up once per import instead of once per row (issue #527): the site_metrics rows of every distinct
        // metric in the file (one query), the submitting user, and the caller's primary organization (the
        // fallback for a row whose team name matches none of their teams).
        const importMetricConfigs = await storage.getMetricWriteConfigs([
          ...new Set(csvData.map((r: any) => r?.metric).filter((m: unknown): m is string => typeof m === 'string' && m !== '')),
        ]);
        const importSubmitter = (await storage.getActiveUserById(measurementImportUser.id)) ?? null;
        let primaryOrganizationLookup: Promise<string | undefined> | undefined;
        const primaryOrganizationId = () =>
          (primaryOrganizationLookup ??= storage
            .getUserOrganizations(measurementImportUser.id)
            .then((orgs) => orgs[0]?.organizationId)
            .catch((error) => {
              // Do not cache a failure: the next row retries, as it did before the lookup was memoized
              primaryOrganizationLookup = undefined;
              throw error;
            }));

        // The caller's role in each organization a row can belong to, looked up once per organization (#514)
        const importRoleCache = new Map<string, string | undefined>();
        const importRoleFor = async (orgId: string | undefined) => {
          const key = orgId ?? '';
          if (!importRoleCache.has(key)) importRoleCache.set(key, await getOrgRole(measurementImportUser, orgId));
          return importRoleCache.get(key);
        };

        // Athletes auto-created earlier in THIS import (create_athletes), so later rows for the same
        // name reuse them instead of creating a duplicate per row.
        const autoCreatedAthletes = new Map<string, any>();

        // Process measurements import
        for (let i = 0; i < csvData.length; i++) {
          const row = csvData[i];
          const rowNum = i + 2; // Account for header row
          // The athlete this row auto-created, until its measurement is written (rolled back if the row fails)
          let rowAutoCreated: { id: string; key: string; name: string; createdTeamName?: string } | null = null;
          try {
            const { firstName, lastName, teamName, date, age, metric, value, units, flyInDistance, notes, gender } = row;

            // Validate required fields
            if (!firstName || !lastName || !teamName || !date || !metric || !value) {
              errors.push({ row: rowNum, error: "First name, last name, team name, date, metric, and value are required" });
              continue;
            }

            // mm:ss ("6:42.5") is seconds; parseFloat would have saved it as 6
            const csvValue = parseImportValue(value);
            if (csvValue === null || csvValue <= 0) {
              errors.push({ row: rowNum, error: `Invalid measurement value: ${value}` });
              continue;
            }

            // Validate metric code (permissive mode - generate warning but continue)
            const metricValidation = importValidationService.validateMetricCode(metric, validationContext);
            if (!metricValidation.valid && metricValidation.warning) {
              warnings.push(`Row ${rowNum}: ${metricValidation.warning}`);
            }

            // Get organization context and teamId for measurement
            let organizationId: string | undefined;
            let teamId: string | undefined;
            const currentUser = req.session.user!;
            if (teamName) {
              // Try to find the team to get organization context and teamId (reuse loaded teams)
              const team = allTeamsForMeasurements.find(t => t.name?.toLowerCase().trim() === teamName.toLowerCase().trim());
              organizationId = team?.organization?.id;
              teamId = team?.id; // Store teamId for measurement
            }
            if (!organizationId) {
              // Fallback to current user's primary organization (looked up once per import)
              organizationId = await primaryOrganizationId();
            }

            // SECURITY (issue #514): the role in THIS row's organization decides, not the session role. Only a
            // coach / org_admin there (or a site admin) may import; Movement Quality scores are checked with the
            // same role, before any athlete matching or creation.
            const rowRole = await importRoleFor(organizationId);
            if (!isMeasurementWriterRole(rowRole)) {
              errors.push({ row: rowNum, error: "Your role in this organization cannot import measurement data" });
              continue;
            }
            assertCanEnterMetric(rowRole, metric);

            // Careful Import: hold ambiguous matches back instead of writing to a guessed athlete
            const { matchResult, error: matchError } = await resolveImportAthlete(
              { firstName, lastName, teamName },
              organizationId,
              Boolean(options.holdAmbiguousMatches),
            );
            if (matchError) {
              errors.push({ row: rowNum, error: matchError });
              continue;
            }

            let matchedAthlete;
            const measurementMode = options.measurementMode || 'match_only';

            if (matchResult.type === 'none') {
              // No suitable match found
              if (measurementMode === 'create_athletes') {
                const athleteKey = `${organizationId ?? ''}:${firstName.toLowerCase().trim()}:${lastName.toLowerCase().trim()}`;
                const alreadyCreated = autoCreatedAthletes.get(athleteKey);

                if (alreadyCreated) {
                  // Created by an earlier row of this import: reuse it rather than creating a duplicate
                  matchedAthlete = alreadyCreated;
                } else {
                  // Auto-create athlete
                  const baseUsername = `${firstName.toLowerCase()}${lastName.toLowerCase()}`.replace(/[^a-z0-9]/g, '');
                  let username = baseUsername;
                  let counter = 1;
                  while (await storage.getUserByUsername(username)) {
                    username = `${baseUsername}${counter}`;
                    counter++;
                  }

                  const newAthlete = await storage.createUser({
                    username,
                    firstName,
                    lastName,
                    emails: [`${username}@temp.local`],
                    phoneNumbers: [],
                    gender: gender || 'Not Specified',
                    password: 'INVITATION_PENDING',
                    isActive: false,
                    role: 'athlete'
                  } as any);

                  matchedAthlete = newAthlete;
                  rowAutoCreated = { id: newAthlete.id, key: athleteKey, name: `${firstName} ${lastName}` };
                  autoCreatedAthletes.set(athleteKey, newAthlete);

                  // Add to team if specified. Tenant isolation: only teams the caller may use
                  // (allTeamsForMeasurements), never the unfiltered storage.getTeams().
                  if (teamName) {
                    let team = allTeamsForMeasurements.find(t => t.name?.toLowerCase().trim() === teamName.toLowerCase().trim());

                    // Handle team creation if needed
                    if (!team && organizationId &&
                        (options.teamHandling === 'auto_create_silent' ||
                         options.teamHandling === 'auto_create_confirm')) {
                      const newTeam = await storage.createTeam({
                        organizationId,
                        name: teamName,
                        level: undefined,
                        notes: 'Auto-created during measurement import'
                      });
                      team = newTeam as any;
                      // Later rows for this team name must find the team created here
                      allTeamsForMeasurements.push({ ...newTeam, organization: { id: organizationId } } as any);

                      if (!createdTeams.has(teamName)) {
                        createdTeams.set(teamName, {
                          id: newTeam.id,
                          name: newTeam.name,
                          athleteCount: 0
                        });
                      }
                      createdTeams.get(teamName)!.athleteCount++;
                      rowAutoCreated.createdTeamName = teamName;
                    }

                    if (team) {
                      try {
                        await storage.addUserToTeam(newAthlete.id, team.id);
                      } catch (error) {
                        console.warn(`Could not add athlete to team:`, error);
                      }
                    }
                  }

                  // The row's organization (the team's, or the caller's fallback) owns the new athlete; an
                  // auto-created team has no .organization, so do not depend on it.
                  if (organizationId) {
                    try {
                      await storage.addUserToOrganization(newAthlete.id, organizationId, 'athlete');
                    } catch (error) {
                      console.warn(`Could not add athlete to organization:`, error);
                    }
                  }
                }

              } else {
                // match_only mode - fail if not found
                let errorMsg = `No matching athlete found for ${firstName} ${lastName}`;
                if (teamName) {
                  errorMsg += ` in team "${teamName}"`;
                }

                // Suggest alternatives if available
                if (matchResult.alternatives && matchResult.alternatives.length > 0) {
                  const suggestions = matchResult.alternatives
                    .slice(0, 2)
                    .map(alt => `${alt.firstName} ${alt.lastName} (${alt.matchReason})`)
                    .join(', ');
                  errorMsg += `. Similar athletes found: ${suggestions}`;
                }

                errors.push({ row: rowNum, error: errorMsg });
                continue;
              }
            }

            // Keep the athlete auto-created above (a 'none' match has no candidate)
            matchedAthlete = matchedAthlete ?? matchResult.candidate;

            if (!matchedAthlete) {
              errors.push({ row: rowNum, error: `No valid athlete match found for ${firstName} ${lastName}` });
              continue;
            }

            // Add warning for medium-confidence matches that were auto-approved
            // (not for an athlete created above: a 'none' match has no matchReason)
            if (matchResult.type !== 'none' && matchResult.confidence < 90) {
              const warningMsg = `${firstName} ${lastName} matched to ${matchedAthlete.firstName} ${matchedAthlete.lastName} ` +
                `(confidence: ${matchResult.confidence}%, reason: ${matchedAthlete.matchReason})`;
              warnings.push(warningMsg);
            }

            const measurementData = {
              userId: matchedAthlete.id,
              date,
              age: age && !isNaN(parseInt(age)) ? parseInt(age) : undefined,
              metric,
              value: csvValue,
              units: units || getDefaultUnit(metric, validationContext.metrics),
              flyInDistance: parseFlyInInput(metric, flyInDistance),
              notes: notes || undefined,
              teamId: teamId || undefined, // Pass teamId from CSV teamName lookup
              isVerified: "false"
            };

            const measurement = await storage.createMeasurement(measurementData, req.session.user!.id, undefined, {
              submitterRole: rowRole,
              authorizedOrganizationId: organizationId,
              metricConfig: importMetricConfigs.get(metric),
              submitter: importSubmitter,
            });

            // The athlete auto-created for this row now has its measurement: keep it and report it
            if (rowAutoCreated) {
              createdAthletes.push({ id: rowAutoCreated.id, name: rowAutoCreated.name });
              warnings.push(`Row ${rowNum}: Created new athlete ${rowAutoCreated.name}`);
              rowAutoCreated = null;
            }

            // DERIVED METRICS: Trigger automatic calculation of derived metrics
            // This ensures metrics like BLOCK_REACH (=BLOCK_JUMP + STANDING_REACH) get calculated on import
            try {
              const calculator = new DerivedMetricCalculator(db);
              await calculator.processNewMeasurement(measurement, {
                event: 'bulk_import',
                userId: req.session.user!.id,
                sourceMeasurementId: measurement.id,
              });
            } catch (derivedError) {
              // Log but don't fail the import if derived metric calculation fails
              console.warn(`[CSV IMPORT] Derived metric calculation failed for measurement ${measurement.id}:`, derivedError);
            }

            // PROFILE SYNC: Update user profile weight/height when physical metrics are imported
            try {
              await syncPhysicalMetricToProfile(
                matchedAthlete.id,
                measurement.metric,
                parseFloat(measurement.value),
                measurement.units || '',
              );
            } catch (syncError) {
              console.warn(`[CSV IMPORT] Profile sync failed for measurement ${measurement.id}:`, syncError);
            }

            results.push({
              action: 'created',
              measurement: {
                id: measurement.id,
                athlete: `${matchedAthlete.firstName} ${matchedAthlete.lastName}`,
                metric: measurement.metric,
                value: measurement.value,
                date: measurement.date
              }
            });
          } catch (error) {
            console.error('Error processing measurement row:', error);
            // The row failed after its athlete was auto-created: do not leave an orphan behind
            if (rowAutoCreated) {
              autoCreatedAthletes.delete(rowAutoCreated.key);
              await removeAutoCreatedAthlete(rowAutoCreated.id);
              // The team stays (the CSV asked for it) but must not report an athlete that no longer exists
              const reportedTeam = rowAutoCreated.createdTeamName ? createdTeams.get(rowAutoCreated.createdTeamName) : undefined;
              if (reportedTeam && reportedTeam.athleteCount > 0) reportedTeam.athleteCount--;
            }
            errors.push({ row: rowNum, error: error instanceof Error ? error.message : 'Unknown error' });
          }
        }
      }

      // Count different action types for summary
      createdCount = results.filter(r => r.action === 'created').length;
      updatedCount = results.filter(r => r.action === 'updated').length;
      matchedCount = results.filter(r => r.action === 'matched' || r.action === 'matched_and_deactivated').length;
      skippedCount = results.filter(r => r.action === 'skipped').length;

      if (errors.length > 0) {
        console.error(`[CSV IMPORT] ${errors.length} errors in ${type} import`);
      }

      const response: ImportResult = {
        type,
        totalRows,
        results,
        errors,
        warnings,
        summary: {
          successful: createdCount + updatedCount + matchedCount,
          created: createdCount,
          updated: updatedCount,
          matched: matchedCount,
          failed: errors.length,
          warnings: warnings.length,
          skipped: skippedCount
        },
        options
      };

      // Add created teams if any
      if (createdTeams.size > 0) {
        response.createdTeams = Array.from(createdTeams.values());
      }

      // Add created athletes if any
      if (createdAthletes.length > 0) {
        response.createdAthletes = createdAthletes;
      }

      res.json(response);
    } catch (error) {
      console.error('Import error:', error);
      res.status(500).json({ message: "Import failed", error: error instanceof Error ? error.message : 'Unknown error' });
    }
  });

  // Export routes
  app.get("/api/export/athletes", requireAuth, async (req, res) => {
    try {
      const currentUser = req.session.user;
      if (!currentUser?.id) {
        return res.status(401).json({ message: "User not authenticated" });
      }

      // Site admins may export all organizations or one; everyone else one organization where they are staff
      const scope = await resolveStaffOrganization(currentUser, req.query.organizationId, true);
      if (scope.error) {
        return res.status(403).json({ message: scope.error });
      }
      const effectiveOrganizationId = scope.organizationId;

      // Get athletes filtered by organization
      const athletes = await storage.getAthletes({ organizationId: effectiveOrganizationId });

      // Transform to CSV format matching import template
      // Headers match client/src/pages/import-export.tsx athletesTemplate (line 689)
      const csvHeaders = [
        'firstName', 'lastName', 'birthDate', 'birthYear', 'graduationYear',
        'gender', 'emails', 'phoneNumbers', 'sports', 'position', 'height', 'weight',
        'school', 'teamName'
      ];

      // Check for multi-team athletes that will lose data in export
      const multiTeamAthletes = athletes.filter(athlete => athlete.teams && athlete.teams.length > 1);
      const hasMultiTeamAthletes = multiTeamAthletes.length > 0;

      const csvRows = athletes.map(athlete => {
        // Export first team only as "teamName" (singular) to match import format
        const teamName = athlete.teams && athlete.teams.length > 0 ? athlete.teams[0].name : '';
        const emails = Array.isArray(athlete.emails) ? athlete.emails.join(';') : (athlete.emails || '');
        const phoneNumbers = Array.isArray(athlete.phoneNumbers) ? athlete.phoneNumbers.join(';') : (athlete.phoneNumbers || '');
        const sports = Array.isArray(athlete.sports) ? athlete.sports.join(';') : (athlete.sports || '');
        const positions = Array.isArray(athlete.positions) ? athlete.positions.join(';') : (athlete.positions || '');

        return [
          athlete.firstName || '',
          athlete.lastName || '',
          athlete.birthDate || '',
          athlete.birthYear || '',
          athlete.graduationYear || '',
          athlete.gender || '',
          emails,
          phoneNumbers,
          sports,
          positions,
          athlete.height || '',
          athlete.weight || '',
          athlete.school || '',
          teamName
        ].map(field => {
          // SECURITY: Sanitize for formula injection, then escape for CSV format
          let value = String(field || '');
          value = sanitizeCSVValue(value);

          // Escape commas and quotes for CSV
          if (value.includes(',') || value.includes('"') || value.includes('\n')) {
            return `"${value.replace(/"/g, '""')}"`;
          }
          return value;
        }).join(',');
      });

      const csvContent = [csvHeaders.join(','), ...csvRows].join('\n');

      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', 'attachment; filename="athletes.csv"');

      // Warn if multi-team athletes have data loss
      if (hasMultiTeamAthletes) {
        res.setHeader('X-Export-Warning', `${multiTeamAthletes.length} athlete(s) with multiple teams; only first team exported`);
      }

      res.send(csvContent);
    } catch (error) {
      console.error("Error exporting athletes:", error);
      res.status(500).json({ message: "Failed to export athletes" });
    }
  });

  app.get("/api/export/measurements", requireAuth, async (req, res) => {
    try {
      const currentUser = req.session.user;
      if (!currentUser?.id) {
        return res.status(401).json({ message: "User not authenticated" });
      }

      // Extract query parameters for filtering
      const {playerId, teamIds, metric, dateFrom, dateTo, birthYearFrom, birthYearTo, ageFrom, ageTo, search, sport, gender, organizationId } = req.query;

      // Site admins may export all organizations or one; everyone else one organization where they are staff
      const scope = await resolveStaffOrganization(currentUser, organizationId, true);
      if (scope.error) {
        return res.status(403).json({ message: scope.error });
      }
      const effectiveOrganizationId = scope.organizationId;

      const requestedTeamIds = typeof teamIds === 'string' && teamIds ? teamIds.split(',') : undefined;
      if (requestedTeamIds && effectiveOrganizationId) {
        const orgTeamIds = new Set((await storage.getTeams(effectiveOrganizationId)).map(t => t.id));
        if (!requestedTeamIds.every(id => orgTeamIds.has(id))) {
          return res.status(403).json({ message: "One or more teams are not in this organization" });
        }
      }

      const filters: MeasurementFilters = {
        playerId: playerId as string,
        teamIds: requestedTeamIds,
        metric: metric as string,
        dateFrom: dateFrom as string,
        dateTo: dateTo as string,
        birthYearFrom: birthYearFrom ? parseInt(birthYearFrom as string) : undefined,
        birthYearTo: birthYearTo ? parseInt(birthYearTo as string) : undefined,
        ageFrom: ageFrom ? parseInt(ageFrom as string) : undefined,
        ageTo: ageTo ? parseInt(ageTo as string) : undefined,
        search: search as string,
        sport: sport as string,
        gender: gender as string,
        organizationId: effectiveOrganizationId,
        includeUnverified: true
      };

      // storage.getMeasurements scopes by the ATHLETE's membership; keep only rows that belong to the organization
      // (strict isolation, as MeasurementService does), and only that organization's teams for the team column.
      const measurements = (await storage.getMeasurements(filters))
        .filter(m => !effectiveOrganizationId || m.organizationId === effectiveOrganizationId)
        .map(m => effectiveOrganizationId && m.user?.teams
          ? { ...m, user: { ...m.user, teams: m.user.teams.filter((t: any) => t.organization?.id === effectiveOrganizationId) } }
          : m);

      // Transform to CSV format matching import template
      // Headers match client/src/pages/import-export.tsx measurementsTemplate (line 694)
      const csvHeaders = [
        'firstName', 'lastName', 'gender', 'teamName', 'date', 'age',
        'metric', 'value', 'units', 'flyInDistance', 'notes', 'display_value'
      ];

      // display_value: mm:ss for duration metrics (site or custom), otherwise the same as value
      const exportedCodes = [...new Set(measurements.map(m => m.metric).filter(Boolean))];
      // Site metrics are keyed by code; custom codes are unique per organization only, so by `${organizationId}:${code}`
      const durationFormats = new Map<string, { displayFormat: 'duration'; decimalPrecision: number }>();
      const exportedOrgIds = [...new Set(measurements.map(m => m.organizationId).filter(Boolean))];
      if (exportedCodes.length > 0) {
        const siteRows = await db
          .select({ code: siteMetrics.code, decimalPrecision: siteMetrics.decimalPrecision })
          .from(siteMetrics)
          .where(and(inArray(siteMetrics.code, exportedCodes), eq(siteMetrics.displayFormat, 'duration')));
        for (const r of siteRows) durationFormats.set(r.code, { displayFormat: 'duration', decimalPrecision: r.decimalPrecision });
        if (exportedOrgIds.length > 0) {
          const customRows = await db
            .select({ organizationId: customOrgMetrics.organizationId, code: customOrgMetrics.code, decimalPrecision: customOrgMetrics.decimalPrecision })
            .from(customOrgMetrics)
            .where(and(
              inArray(customOrgMetrics.code, exportedCodes),
              inArray(customOrgMetrics.organizationId, exportedOrgIds),
              eq(customOrgMetrics.displayFormat, 'duration'),
            ));
          for (const r of customRows) durationFormats.set(`${r.organizationId}:${r.code}`, { displayFormat: 'duration', decimalPrecision: r.decimalPrecision });
        }
      }

      // Check for measurements with multi-team users that will lose data in export
      const multiTeamMeasurements = measurements.filter(m => m.user?.teams && m.user.teams.length > 1);
      const hasMultiTeamMeasurements = multiTeamMeasurements.length > 0;

      const csvRows = measurements.map(measurement => {
        const user = measurement.user;
        // Export first team only as "teamName" (singular) to match import format
        const teamName = user?.teams && user.teams.length > 0 ? user.teams[0].name : '';
        const durationFormat = durationFormats.get(measurement.metric)
          ?? durationFormats.get(`${measurement.organizationId}:${measurement.metric}`);

        return [
          user?.firstName || '',
          user?.lastName || '',
          user?.gender || '',
          teamName,
          measurement.date || '',
          measurement.age || '',
          measurement.metric || '',
          measurement.value || '',
          measurement.units || '',
          measurement.flyInDistance || '',
          measurement.notes || '',
          durationFormat && measurement.value && Number.isFinite(Number(measurement.value))
            ? formatMeasurement(Number(measurement.value), durationFormat)
            : measurement.value || ''
        ].map(field => {
          // SECURITY: Sanitize for formula injection, then escape for CSV format
          let value = String(field || '');
          value = sanitizeCSVValue(value);

          // Escape commas and quotes for CSV
          if (value.includes(',') || value.includes('"') || value.includes('\n')) {
            return `"${value.replace(/"/g, '""')}"`;
          }
          return value;
        }).join(',');
      });

      const csvContent = [csvHeaders.join(','), ...csvRows].join('\n');

      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', 'attachment; filename="measurements.csv"');

      // Warn if measurements have multi-team users with data loss
      if (hasMultiTeamMeasurements) {
        res.setHeader('X-Export-Warning', `${multiTeamMeasurements.length} measurement(s) from athletes with multiple teams; only first team exported`);
      }

      res.send(csvContent);
    } catch (error) {
      console.error("Error exporting measurements:", error);
      res.status(500).json({ message: "Failed to export measurements" });
    }
  });

  app.get("/api/export/teams", requireAuth, async (req, res) => {
    try {
      const currentUser = req.session.user;
      if (!currentUser?.id) {
        return res.status(401).json({ message: "User not authenticated" });
      }

      // Transform to CSV format with all database fields
      const csvHeaders = [
        'id', 'name', 'organizationId', 'organizationName', 'level', 'notes', 'createdAt'
      ];

      // Determine the effective organization based on permissions so a caller
      // cannot export teams from organizations they do not belong to.
      // Coerce to a single string: a repeated query param (?organizationId=a&organizationId=b)
      // arrives as an array; treat anything non-string as "no org requested" rather
      // than passing an array into the org filter and bypassing the access check.
      const rawRequestedOrgId = req.query.organizationId;
      const requestedOrgId = typeof rawRequestedOrgId === 'string' ? rawRequestedOrgId : undefined;
      let teams;
      if (currentUser.isSiteAdmin) {
        // Site admins may export a specific org, or all when none is requested.
        teams = await storage.getTeams(requestedOrgId);
      } else if (requestedOrgId) {
        const scope = await resolveStaffOrganization(currentUser, requestedOrgId, false);
        if (scope.error) {
          return res.status(403).json({ message: scope.error });
        }
        teams = await storage.getTeams(requestedOrgId);
      } else {
        // Teams of ALL the organizations where the caller is coach/org_admin, not just one.
        const userOrgs = await storage.getUserOrganizations(currentUser.id);
        const orgIds = new Set(userOrgs.filter(uo => isMeasurementWriterRole(uo.role)).map(uo => uo.organizationId));
        if (orgIds.size === 0) {
          return res.status(403).json({ message: "Only coaches and organization admins can export teams" });
        }
        teams = (await storage.getTeams()).filter(t => t.organizationId && orgIds.has(t.organizationId));
      }

      const csvRows = teams.map(team => {
        return [
          team.id,
          team.name,
          team.organizationId,
          team.organization?.name || '',
          team.level || '',
          team.notes || '',
          team.createdAt
        ].map(field => {
          // Escape commas and quotes for CSV
          const value = String(field || '');
          if (value.includes(',') || value.includes('"') || value.includes('\n')) {
            return `"${value.replace(/"/g, '""')}"`;
          }
          return value;
        }).join(',');
      });

      const csvContent = [csvHeaders.join(','), ...csvRows].join('\n');

      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', 'attachment; filename="teams.csv"');
      res.send(csvContent);
    } catch (error) {
      console.error("Error exporting teams:", error);
      res.status(500).json({ message: "Failed to export teams" });
    }
  });

// Template Wizard endpoint - generates customized templates with team/metric selection
  app.post("/api/import/templates/wizard", uploadLimiter, requireAuth, async (req, res) => {
    try {
      const currentUser = req.session.user;
      if (!currentUser?.id) {
        return res.status(401).json({ message: "User not authenticated" });
      }

      const { type, teamIds, metricCodes, includeExamples } = req.body;

      // Validate type parameter
      if (!type || (type !== 'athletes' && type !== 'measurements')) {
        return res.status(400).json({ message: "Invalid type. Must be 'athletes' or 'measurements'" });
      }

      // Validate teamIds - array check and size limits
      const MAX_TEAM_SELECTION = 50;
      if (!teamIds || !Array.isArray(teamIds) || teamIds.length === 0) {
        return res.status(400).json({ message: "At least one team is required" });
      }
      if (teamIds.length > MAX_TEAM_SELECTION) {
        return res.status(400).json({ message: `Maximum ${MAX_TEAM_SELECTION} teams allowed` });
      }

      // Validate UUID format for all teamIds
      const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      const invalidTeamIds = teamIds.filter((id: unknown) => typeof id !== 'string' || !uuidRegex.test(id));
      if (invalidTeamIds.length > 0) {
        return res.status(400).json({ message: "Invalid team ID format" });
      }

      // Validate metricCodes if provided
      const MAX_METRIC_SELECTION = 100;
      if (metricCodes !== undefined) {
        if (!Array.isArray(metricCodes)) {
          return res.status(400).json({ message: "metricCodes must be an array" });
        }
        if (metricCodes.length > MAX_METRIC_SELECTION) {
          return res.status(400).json({ message: `Maximum ${MAX_METRIC_SELECTION} metrics allowed` });
        }
        // Validate metric codes are alphanumeric with underscores (max 50 chars)
        const codeRegex = /^[A-Z0-9_]{1,50}$/i;
        const invalidCodes = metricCodes.filter((code: unknown) =>
          typeof code !== 'string' || !codeRegex.test(code)
        );
        if (invalidCodes.length > 0) {
          return res.status(400).json({ message: "Invalid metric code format" });
        }
      }

      // SECURITY: Get user's accessible organizations for multi-tenant filtering
      // Use cached version to reduce redundant DB queries
      const userOrgs = await getCachedUserOrganizations(req, currentUser.id);
      const userOrgIds = new Set(userOrgs.map(uo => uo.organizationId));

      // Get all teams then filter to user's accessible teams
      const allTeams = await storage.getTeams();
      const accessibleTeams = allTeams.filter(t =>
        currentUser.isSiteAdmin || userOrgIds.has(t.organization?.id || '')
      );

      // Filter to selected teams that user can access
      const selectedTeams = accessibleTeams.filter(t => teamIds.includes(t.id));

      // Check if any requested teams exist but user doesn't have access
      const existingTeamIds = allTeams.filter(t => teamIds.includes(t.id)).map(t => t.id);
      const unauthorizedTeamIds = existingTeamIds.filter(id => !selectedTeams.some(t => t.id === id));

      // SECURITY: Return 403 if user is trying to access teams they don't have permission for
      if (unauthorizedTeamIds.length > 0) {
        // SECURITY: Log unauthorized cross-org access attempt
        const attemptedTeamIds = teamIds.filter(id => !selectedTeams.some(t => t.id === id));

        // Log to console for immediate visibility
        console.warn('[SECURITY] Unauthorized cross-org team access attempt:', {
          userId: currentUser.id,
          username: currentUser.username,
          attemptedTeamIds,
          accessibleTeamIds: selectedTeams.map(t => t.id),
          timestamp: new Date().toISOString(),
          ip: req.ip || req.socket.remoteAddress,
          userAgent: req.get('user-agent'),
        });

        // Persist to audit log for security monitoring
        logAuthorizationFailure(currentUser.id, 'generate_template', 'team', {
          attemptedOrgId: attemptedTeamIds.join(','), // Store attempted team IDs as comma-separated string
          userOrgIds: Array.from(userOrgIds),
          ipAddress: req.ip || req.socket.remoteAddress,
          userAgent: req.get('user-agent'),
          route: req.path,
          method: req.method,
        });

        return res.status(403).json({ message: "You do not have access to one or more selected teams" });
      }

      // 404 only when teams genuinely don't exist (not an authorization issue)
      if (selectedTeams.length === 0) {
        return res.status(404).json({ message: "No valid teams found in your organizations" });
      }

      // Using COMMON_METRICS imported from @shared/import-types

      if (type === 'athletes') {
        // Generate athlete template
        const headers = [
          'firstName', 'lastName', 'birthDate', 'birthYear', 'graduationYear',
          'gender', 'emails', 'phoneNumbers', 'sports', 'position', 'height',
          'weight', 'school', 'teamName'
        ];

        const exampleRows = includeExamples
          ? templateGeneratorService.generateExampleRows('athletes', selectedTeams, [], 3)
          : [];

        const csvContent = templateGeneratorService.buildCsvContent(
          headers,
          exampleRows,
          includeExamples ? 'Example athlete import template' : undefined
        );

        return res.json({
          csvContent,
          headers,
          teams: selectedTeams.map(t => ({ id: t.id, name: t.name })),
          exampleRows,
        });

      } else {
        // Generate measurement template
        // Validate that we have teams with organization context
        if (selectedTeams.length === 0) {
          return res.status(400).json({ message: "No valid teams provided" });
        }

        // Get organization context from first team
        const organizationId = selectedTeams[0]?.organization?.id;
        if (!organizationId) {
          return res.status(400).json({
            message: "Team missing organization context. Please contact support."
          });
        }

        // Get enabled metrics for organization
        let enabledMetrics: any[] = [];

        if (organizationId) {
          try {
            // Try to get organization-specific enabled metrics
            const orgMetrics = await metricService.getOrganizationMetrics(
              organizationId,
              currentUser.id,
              { enabledOnly: true }
            );
            enabledMetrics = orgMetrics.map(om => ({
              code: om.siteMetric.code,
              label: om.siteMetric.label,
              unit: om.siteMetric.unit,
            }));
          } catch (error) {
            console.warn('Could not get organization metrics, falling back to site metrics:', error);
          }
        }

        // Fall back to site metrics if no org metrics
        if (enabledMetrics.length === 0) {
          const siteMetricsData = await storage.getSiteMetrics({ includeInactive: false });
          enabledMetrics = siteMetricsData.map(sm => ({
            code: sm.code,
            label: sm.label,
            unit: sm.unit,
          }));
        }

        // Filter by requested metric codes or use common metrics
        let metricsToUse = enabledMetrics;
        if (metricCodes && Array.isArray(metricCodes) && metricCodes.length > 0) {
          metricsToUse = enabledMetrics.filter(m => metricCodes.includes(m.code));
        } else {
          // Default to common metrics that are enabled
          metricsToUse = enabledMetrics.filter(m => COMMON_METRICS.includes(m.code));
          if (metricsToUse.length === 0) {
            // If no common metrics are enabled, use all enabled metrics
            metricsToUse = enabledMetrics;
          }
        }

        const headers = [
          'firstName', 'lastName', 'teamName', 'date', 'age',
          'metric', 'value', 'units', 'flyInDistance', 'notes', 'gender'
        ];

        const exampleRows = includeExamples && metricsToUse.length > 0
          ? templateGeneratorService.generateExampleRows(
              'measurements',
              selectedTeams,
              metricsToUse.map(m => ({ code: m.code, unit: m.unit })),
              Math.min(6, metricsToUse.length * 2)
            )
          : [];

        const csvContent = templateGeneratorService.buildCsvContent(
          headers,
          exampleRows,
          includeExamples ? 'Example measurement import template' : undefined
        );

        return res.json({
          csvContent,
          headers,
          enabledMetrics: metricsToUse,
          teams: selectedTeams.map(t => ({ id: t.id, name: t.name })),
          exampleRows,
        });
      }
    } catch (error) {
      console.error("Template wizard error:", error);
      const isDevelopment = process.env.NODE_ENV !== 'production';
      res.status(500).json({
        message: "Failed to generate template",
        ...(isDevelopment && {
          error: error instanceof Error ? error.message : String(error)
        })
      });
    }
  });

  // Template download endpoints - provide dynamic CSV templates with valid values
  app.get("/api/import/templates/athletes", requireAuth, async (req, res) => {
    try {
      // Load validation context to get active sports
      const validationContext = await importValidationService.loadValidationContext();

      // Get valid sport codes
      const validSports = importValidationService.getValidSportCodes(validationContext);

      // CSV header row
      const headers = [
        'firstName', 'lastName', 'birthDate', 'birthYear', 'graduationYear',
        'gender', 'emails', 'phoneNumbers', 'sports', 'position', 'height', 'weight',
        'school', 'teamName'
      ];

      // Comment line showing valid sports (limit to 30 for readability in Excel/Sheets)
      const maxToShow = 30;
      const displaySports = validSports.slice(0, maxToShow);
      const sportsSuffix = validSports.length > maxToShow
        ? ` ... and ${validSports.length - maxToShow} more`
        : '';
      const commentLine = `# Valid sports: ${displaySports.join(', ')}${sportsSuffix}`;

      // Build CSV content
      const csvContent = `${commentLine}\n${headers.join(',')}`;

      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', 'attachment; filename="athletes-template.csv"');
      res.send(csvContent);
    } catch (error) {
      console.error("Error generating athletes template:", error);
      res.status(500).json({ message: "Failed to generate athletes template" });
    }
  });

  app.get("/api/import/templates/measurements", requireAuth, async (req, res) => {
    try {
      // Load validation context to get active metrics
      const validationContext = await importValidationService.loadValidationContext();

      // Get valid metrics with units
      const validMetrics = Array.from(validationContext.metrics.values())
        .map(metric => {
          const unit = metric.unit || '';
          return unit ? `${metric.code} (${unit})` : metric.code;
        });

      // CSV header row
      const headers = [
        'firstName', 'lastName', 'teamName', 'date', 'age',
        'metric', 'value', 'units', 'flyInDistance', 'notes', 'gender'
      ];

      // Comment line showing valid metrics with units (limit to 30 for readability)
      const maxToShow = 30;
      const displayMetrics = validMetrics.slice(0, maxToShow);
      const metricsSuffix = validMetrics.length > maxToShow
        ? ` ... and ${validMetrics.length - maxToShow} more`
        : '';
      const commentLine = `# Valid metrics: ${displayMetrics.join(', ')}${metricsSuffix}`;

      // Build CSV content
      const csvContent = `${commentLine}\n${headers.join(',')}`;

      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', 'attachment; filename="measurements-template.csv"');
      res.send(csvContent);
    } catch (error) {
      console.error("Error generating measurements template:", error);
      res.status(500).json({ message: "Failed to generate measurements template" });
    }
  });

  console.log("✅ Import/Export routes registered");
}
