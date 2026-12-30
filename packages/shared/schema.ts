/**
 * Database Schema - Refactored Barrel Export
 *
 * BACKWARD COMPATIBILITY GUARANTEE
 *
 * This file re-exports all schema components from the new domain-based structure in schema/.
 * All existing imports from "@shared/schema" continue to work without changes.
 *
 * Schema Organization:
 * -------------------
 * schema/
 * ├── enums.ts              - All PostgreSQL enum type definitions
 * ├── constants.ts          - Constants (MetricType object, TeamLevel, Gender, etc.)
 * ├── types.ts              - TypeScript type exports from tables and enums
 * ├── relations.ts          - Drizzle ORM relations between tables
 * ├── validation.ts         - Zod validation schemas derived from the tables
 * └── tables/               - Domain-based table definitions
 *     ├── core.ts           - organizations, teams, users, athleteProfiles, userTeams
 *     ├── metrics.ts        - siteMetrics, organizationMetrics, siteSports, sitePositions
 *     ├── benchmarks.ts     - siteBenchmarks, customBenchmarks, organizationBenchmarks
 *     ├── measurements.ts   - measurements, peerPercentileCache
 *     ├── membership.ts     - userOrganizations, invitations, membershipRequests
 *     ├── auth.ts           - auditLogs, sessions, emailVerificationTokens, accountLinkingTokens
 *     ├── settings.ts       - siteSettings
 *     ├── reports.ts        - reports, reportSnapshots, reportBenchmarks
 *     ├── wellness.ts       - wellnessTemplates, wellnessRequests, wellnessResponses
 *     ├── gamification.ts   - achievementDefinitions, userAchievements, goals
 *     ├── global-athletes.ts - globalAthletes, userGlobalAthleteLinks, globalAthleteAuditLog, globalAthleteClaims
 *     ├── notifications.ts  - pushSubscriptions, notificationPreferences, notificationHistory, orgNotificationSettings
 *     └── events.ts         - events, eventRegistrations, eventInvitations, eventMetrics, eventFreezeOverrides
 *
 * Benefits:
 * --------
 * - Improved maintainability: Domain-based organization makes finding tables easier
 * - Better IDE performance: Smaller files load and typecheck faster
 * - Easier collaboration: Reduces merge conflicts in large files
 * - Clearer dependencies: Import statements show cross-domain relationships
 * - Backward compatible: Zero breaking changes for existing code
 */

// Re-export everything from the new modular schema structure
export * from "./schema/index";

// Note: Complex types (SiteSportWithPositions, EventWithCounts, etc.)
// are now defined in schema/types.ts and exported via schema/index.ts
