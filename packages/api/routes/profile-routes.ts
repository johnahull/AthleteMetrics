/**
 * Profile and user management routes
 * Extracted from routes.ts for better maintainability
 */

import { recalculateMeasurementAges } from '../lib/measurement-age';
import type { Express } from "express";
import { z } from "zod";
import { eq, and, isNull, ne, sql } from "drizzle-orm";
import { storage } from "../storage";
import { db } from "../db";
import { requireAuth } from "../middleware";
import { completeProfileSchema, userOrganizations, users, measurements, membershipRequests } from "@shared/schema";
import { parentAthleteLinks } from "@shared/schema/tables/coppa";
import { isUnder13, isMinorAge, isTeenMinor, isOwnBirthDateLocked, OWN_BIRTH_DATE_LOCKED_MESSAGE } from "@shared/coppa-utils";
import { isPlaceholderEmail } from "@shared/email-utils";
import { getMissingProfileFields } from "../services/profile-completion";
import { loadProfileStatus } from "../services/profile-status";
import { deleteUserSessions } from "../lib/session-helpers";
import { coppaService } from "../services/coppa-service";
import { emailService } from "../services/email-service";
import { availabilityCheckLimiter } from "./registration-routes";
import type { OnboardingStatusResponse } from "@shared/schema/types";
import { handleParentEmailUpdate } from "../services/parent-link-helper";
import { requestMembershipByJoinCode } from "../services/join-by-code-service";

export async function sendNewEmailVerification(user: { id: string; firstName: string; username: string }, email: string) {
  const { token } = await storage.createEmailVerificationToken(user.id, email);
  emailService.sendEmailVerification(email, {
    userName: user.firstName,
    accountName: user.username,
    verificationLink: `${process.env.APP_URL || process.env.BASE_URL || 'https://athletemetrics.app'}/verify-email?token=${token}`,
  }).catch((err: unknown) => console.error("[ProfileComplete] verification email failed:", err));
}

export function registerProfileRoutes(app: Express) {
  /**
   * Get onboarding status for current user
   */
  app.get("/api/profile/onboarding-status", requireAuth, async (req, res) => {
    try {
      const currentUser = req.session.user;

      if (!currentUser?.id) {
        return res.status(401).json({ message: "User not authenticated" });
      }

      const dbUser = await storage.getUser(currentUser.id);
      if (!dbUser) {
        return res.status(404).json({ message: "User not found" });
      }

      // Note: Role information is not included in this response because
      // the frontend already has user.role from the auth session context.
      // This endpoint only provides onboarding-specific flags.
      const response: OnboardingStatusResponse = {
        hasCompletedOnboarding: dbUser.hasCompletedOnboarding ?? false,
        isSiteAdmin: dbUser.isSiteAdmin ?? false,
      };
      res.json(response);
    } catch (error) {
      console.error("Error fetching onboarding status:", error);
      res.status(500).json({ message: "Failed to fetch onboarding status" });
    }
  });

  /**
   * Update onboarding status for current user
   */
  app.put("/api/profile/onboarding-status", requireAuth, async (req, res) => {
    try {
      const currentUser = req.session.user;

      if (!currentUser?.id) {
        return res.status(401).json({ message: "User not authenticated" });
      }

      // Validate request body with Zod
      const onboardingStatusSchema = z.object({
        completed: z.boolean()
      });

      const parseResult = onboardingStatusSchema.safeParse(req.body);
      if (!parseResult.success) {
        return res.status(400).json({
          message: "Invalid request body",
          errors: parseResult.error.issues
        });
      }

      const { completed } = parseResult.data;

      await storage.updateUser(currentUser.id, {
        hasCompletedOnboarding: completed,
      });

      res.json({
        hasCompletedOnboarding: completed,
        message: completed ? "Onboarding marked as completed" : "Onboarding status reset",
      });
    } catch (error) {
      console.error("Error updating onboarding status:", error);
      res.status(500).json({ message: "Failed to update onboarding status" });
    }
  });

  /**
   * Complete the profile of an athlete who is missing a birthdate and/or a real email.
   * Status is always re-read from the DB (never the session cache). Fields that are not
   * missing are ignored. Under-13 athletes go to pending_consent and lose every session.
   */
  app.post("/api/profile/complete", availabilityCheckLimiter, requireAuth, async (req, res) => {
    const userId = req.session.user!.id;
    const parsed = completeProfileSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({ message: "Validation error", errors: parsed.error.issues });
    }
    const body = parsed.data;
    const fail = (status: number, message: string, field?: string) =>
      ({ status, body: { message, ...(field ? { errors: [{ field, message }] } : {}) } });

    try {
      const outcome = await db.transaction(async (tx) => {
        // Row lock serialises parallel submits for the same user.
        const [user] = await tx.select().from(users).where(eq(users.id, userId)).for("update");
        if (!user) return fail(404, "User not found");
        const orgs = await tx.select({ role: userOrganizations.role, organizationId: userOrganizations.organizationId })
          .from(userOrganizations).where(eq(userOrganizations.userId, userId));
        const [link] = await tx.select({ id: parentAthleteLinks.id }).from(parentAthleteLinks)
          .where(and(eq(parentAthleteLinks.parentUserId, userId), eq(parentAthleteLinks.isActive, true))).limit(1);
        const missing = getMissingProfileFields(user, orgs, !!link);
        if (missing.length === 0) return fail(409, "Profile is already complete");

        const needDob = missing.includes("birthDate");
        const needEmail = missing.includes("email");
        const updates: Partial<typeof users.$inferInsert> = {};
        let under13 = false;
        let teen = false;
        let parentEmail: string | undefined;

        if (needEmail) {
          if (!body.email || isPlaceholderEmail(body.email)) return fail(400, "A valid email is required.", "email");
          // Serialise concurrent claims of the same address (users.emails has no unique constraint).
          await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${'profile-email:' + body.email.toLowerCase()}))`);
          const [taken] = await tx.select({ id: users.id }).from(users)
            .where(and(sql`lower(${body.email}) = ANY(SELECT lower(e) FROM unnest(${users.emails}) e)`, ne(users.id, userId), isNull(users.deletedAt))).limit(1);
          if (taken) return fail(409, "That email is already in use.", "email");
          updates.emails = [body.email];
          updates.isEmailVerified = false;
        }

        // A stored birthdate still needs its age rules (consent / parent link) when only the email is missing.
        const dob = needDob ? body.birthDate : user.birthDate;
        if (needDob && !dob) return fail(400, "Birthdate is required.", "birthDate");
        if (dob) {
          const [y, m, d] = dob.split("-").map(Number);
          const probe = new Date(Date.UTC(y, m - 1, d));
          let minor = false;
          try {
            // Date.UTC maps years 0-99 to 1900-1999, so reject implausible years before any age maths.
            if (y < 1900) throw new Error("implausible year");
            if (probe.getUTCMonth() !== m - 1 || probe.getUTCDate() !== d) throw new Error("not a calendar date");
            if (probe.getTime() > Date.now()) throw new Error("future date");
            under13 = isUnder13(dob) && (needDob || user.coppaStatus === "not_applicable");
            minor = isMinorAge(dob);
            teen = isTeenMinor(dob);
          } catch {
            if (needDob) return fail(400, "Invalid date format or future date.", "birthDate");
          }
          // No date is stored here, so this only refuses one that contradicts a minor's birth year or other evidence on file
          if (needDob && isOwnBirthDateLocked(user, dob)) return fail(403, OWN_BIRTH_DATE_LOCKED_MESSAGE, "birthDate");
          const athleteEmail = updates.emails?.[0] ?? user.emails?.find((e) => !isPlaceholderEmail(e));
          // One already on file stays: only an org admin or site admin changes it
          parentEmail = user.parentEmail?.toLowerCase() ?? body.parentEmail;
          if (under13 && !parentEmail) return fail(400, "Parent or guardian email is required for athletes under 13.", "parentEmail");
          if (parentEmail && (parentEmail === athleteEmail?.toLowerCase() || (user.emails ?? []).some((e) => e.toLowerCase() === parentEmail))) return fail(400, "Parent email must differ from the athlete's email.", "parentEmail");
          if (needDob) {
            updates.birthDate = dob;
            updates.birthYear = y;
            updates.isMinor = minor;
          }
          if (minor && parentEmail) updates.parentEmail = parentEmail;
          if (under13) updates.coppaStatus = "pending_consent";
        }

        // Conditional write: a concurrent session cannot overwrite a stored birthdate.
        const where = needDob ? and(eq(users.id, userId), isNull(users.birthDate)) : eq(users.id, userId);
        const written = await tx.update(users).set(updates).where(where).returning({ id: users.id });
        if (written.length === 0) return fail(409, "Profile is already complete");
        if (needDob) await recalculateMeasurementAges(tx, eq(measurements.userId, userId));

        const athleteOrgId = orgs.find((o) => o.role === "athlete")?.organizationId ?? null;
        return { ok: true as const, user, updates, under13, teen, parentEmail, athleteOrgId, needEmail };
      });

      if (!("ok" in outcome)) return res.status(outcome.status).json(outcome.body);
      const { user, updates, under13, teen, parentEmail, athleteOrgId, needEmail } = outcome;

      // Written only once the completion has succeeded; an audit failure must not turn a saved profile into a 500.
      const auditCompletion = () => storage.createAuditLog({
        userId,
        action: "profile_completed",
        resourceType: "user",
        resourceId: userId,
        ipAddress: req.ip,
        userAgent: req.get("user-agent"),
        details: JSON.stringify({ birthDateSet: !!updates.birthDate, emailSet: needEmail, under13 }),
      }).catch((err: unknown) => console.error("[ProfileComplete] audit log failed:", err));

      if (under13 && parentEmail) {
        // Before initiateConsent, which names the organization to the parent. A 13+ user confirms on /join/CODE instead.
        const joined = body.joinCode
          ? await requestMembershipByJoinCode({ userId, joinCode: body.joinCode, ip: req.ip, userAgent: req.get("user-agent") })
          : undefined;
        const consent = await coppaService.initiateConsent({
          athleteUserId: userId,
          parentEmail,
          organizationId: athleteOrgId ?? undefined,
          ip: req.ip,
          userAgent: req.get("user-agent"),
        });
        if (!consent.success) {
          // Undo the committed write so the child keeps a usable session and can retry.
          const restore: Record<string, unknown> = {};
          for (const key of Object.keys(updates)) restore[key] = (user as Record<string, unknown>)[key] ?? null;
          // The child has shown to be a minor: keep the flag, or the retry could enter an adult date
          delete restore.isMinor;
          await db.transaction(async (tx) => {
            await tx.update(users).set(restore).where(eq(users.id, userId));
            // Without pending_consent the request would become visible to staff
            if (joined?.request) await tx.delete(membershipRequests).where(eq(membershipRequests.id, joined.request.id));
            if ('birthDate' in restore) await recalculateMeasurementAges(tx, eq(measurements.userId, userId));
          });
          if (joined?.request) {
            await storage.createAuditLog({
              userId,
              action: "membership_request_cancelled",
              resourceType: "membership_request",
              resourceId: joined.request.id,
              details: JSON.stringify({ organizationId: joined.request.organizationId, reason: "consent_initiation_failed" }),
              ipAddress: req.ip,
              userAgent: req.get("user-agent"),
            }).catch((err: unknown) => console.error("[ProfileComplete] audit log failed:", err));
          }
          return res.status(500).json({ message: "We could not start the parental consent request. Please try again." });
        }
        auditCompletion();
        if (needEmail && updates.emails) {
          await sendNewEmailVerification(user, updates.emails[0])
            .catch((err: unknown) => console.error("[ProfileComplete] verification token failed:", err));
        }
        // Only now end every session of this user, including the current one.
        await deleteUserSessions(userId);
        await new Promise<void>((resolve) => req.session.destroy(() => resolve()));
        return res.status(200).json({
          success: true,
          requiresParentalConsent: true,
          join: joined?.join,
          message: !consent.emailSent
            ? "Thanks. We could not send the consent email to your parent. Please ask them to visit the consent page directly, or try again later."
            : "Thanks. A consent email has been sent to your parent or guardian. You will be able to log in once they approve your account.",
        });
      }

      // The profile is already committed, so a failing follow-up must not return 500 (a retry would only get 409).
      if (teen && parentEmail) {
        try {
          await handleParentEmailUpdate(userId, parentEmail, { firstName: user.firstName, birthDate: (updates.birthDate ?? user.birthDate) as string }, athleteOrgId);
        } catch (err) {
          console.error("[ProfileComplete] parent link failed:", err);
        }
      }

      if (needEmail && updates.emails) {
        const newEmail = updates.emails[0];
        await sendNewEmailVerification(user, newEmail)
          .catch((err: unknown) => console.error("[ProfileComplete] verification token failed:", err));
        req.session.user = { ...req.session.user!, email: newEmail, emailVerified: false };
      }
      auditCompletion();
      // Cache completion only for users the gate itself would cache (never minors or consent states).
      const after = await loadProfileStatus(userId);
      if (after && after.missing.length === 0 && after.cacheable) req.session.profileCheck = { userId, missing: [] };

      return res.json({ success: true });
    } catch (error) {
      console.error("Error completing profile:", error);
      return res.status(500).json({ message: "Failed to complete profile" });
    }
  });

  console.log("✅ Profile routes registered");
}
