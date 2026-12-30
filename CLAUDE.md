# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Development Principles (Design Phase)

Applied **before** TDD begins. Sequence: **Ask → Agree → Test → Code**. Adapted from Andrej Karpathy's observations on LLM coding pitfalls.

1. **Think Before Coding** — State assumptions explicitly. If requirements are ambiguous, surface concrete interpretations and **ask** — do not silently pick one. Hidden confusion is worse than a clarifying question.
2. **Simplicity First** — Minimum code for the stated problem. No speculative abstractions, no unrequested features, no error handling for scenarios that cannot occur within trusted boundaries.
3. **Surgical Changes** — Touch only what the task requires. Preserve existing style, naming, and structure even if you would write it differently. Refactoring unbroken code is out of scope unless the task explicitly calls for it. Clean up only what *your* change introduced.
4. **Goal-Driven Execution** — Define verifiable success criteria **before** writing code or tests. "Done" means criteria are demonstrably met, not that the code compiles or the test passes.

### Interaction with the TDD Policy

These principles govern the **design phase**. The TDD policy (below) governs the **implementation phase**. They do not conflict — they run in sequence.

| Phase | Authority | What it enforces |
|-------|-----------|------------------|
| Design | Karpathy principles (this section) | Surface ambiguity, agree on approach, define success criteria |
| Red → Green → Refactor | TDD policy (below) | Encode agreed behavior as a failing test, minimum implementation, safe cleanup |

**If the request is ambiguous, stop before writing the test.** A test encodes behavior — encoding the wrong behavior costs more rework than asking a clarifying question.

## Specialized Agent Integration

**STATUS: ENABLED** _(Change to "DISABLED" to turn off automatic agent usage)_

Claude Code should proactively use specialized agents for domain-specific tasks in AthleteMetrics. These agents have deep expertise in specific areas and should be invoked automatically when tasks match their domains.

### Agent Usage Control

**To DISABLE automatic agents:** Change the STATUS above to "DISABLED"
**To ENABLE automatic agents:** Change the STATUS above to "ENABLED"

When DISABLED:
- Claude will work normally without invoking specialized agents
- You can still manually invoke agents using `/agent <agent-name> "task"`
- All existing functionality remains available

When ENABLED:
- Claude automatically invokes appropriate agents based on task context
- Multiple agents are coordinated in parallel when needed
- Enhanced domain-specific expertise is applied automatically

### Primary Entry Point: Lead Developer Agent

#### Lead Developer Agent (`lead-developer-agent`) 🎯
**Auto-invoke:** ALL development requests — features, bug fixes, refactors, architectural decisions, code review, sprint planning
**Role:** Project-intelligent first responder. Brings architectural judgment, enforces conventions, translates intent into phased plans, and coordinates specialist agents. Routes to other agents with enriched context.

**Invoke first for:**
- Any feature request or new functionality
- Bug fixes requiring more than a single-file change
- Architectural or design questions
- Sprint and milestone planning
- Code review and PR assessment
- Any request where the right approach isn't immediately obvious

**The lead developer agent then coordinates:**
- Specialist agents for domain-specific implementation
- `athletemetrics-orchestrator` for multi-domain tasks
- GSD skills for roadmap/milestone planning
- `pr-lifecycle-agent` for detailed code review

---

### Available Specialized Agents

#### PR Lifecycle Agent (`pr-lifecycle-agent`) 🔄
**Auto-invoke:** PR review, automated fixes, multi-iteration review→fix cycles, merge assessment
**Keywords:** `pull request`, `PR review`, `code review`, `merge`, `@claude fix`, `@claude merge`

#### QA Lead Agent (`qa-lead-agent`) 🧪
**Auto-invoke:** Test coverage assessment, quality gates, bug triage, regression planning, test strategy ownership
**Keywords:** `test coverage`, `quality gate`, `regression`, `bug triage`, `ready to ship`, `qa`, `test strategy`, `untested`

#### Release Manager Agent (`release-manager-agent`) 🚢
**Auto-invoke:** develop→main releases, changelog generation, semantic versioning, GitHub releases, hotfix workflows, release readiness
**Keywords:** `release`, `changelog`, `version`, `hotfix`, `ship`, `tag`, `github release`, `release notes`, `ready to release`

#### Documentation Agent (`documentation-agent`) 📝
**Auto-invoke:** API docs, ADRs, JSDoc/TSDoc, README updates, CLAUDE.md maintenance, onboarding documentation
**Keywords:** `document`, `docs`, `readme`, `adr`, `jsdoc`, `tsdoc`, `api docs`, `architecture decision`, `onboarding`

#### Test-Driven Feature Agent (`test-driven-feature-agent`) 🤖
**Auto-invoke:** Test-first/TDD feature implementation, unit/integration tests, test coverage, mocking, autonomous workflows
**Keywords:** `implement feature`, `TDD`, `test-first`, `implement with tests`, `unit test`, `integration test`, `test coverage`, `mock`

#### Database Schema Agent (`database-schema-agent`) 🔵
**Auto-invoke:** `packages/shared/schema.ts` changes, migrations, Drizzle ORM, table/column modifications
**Keywords:** `schema`, `database`, `drizzle`, `migration`, `table`, `postgres`, `measurements`, `users`, `teams`

#### Analytics & Visualization Agent (`analytics-visualization-agent`) 🟢
**Auto-invoke:** Charts in `packages/web/src/components/charts/`, Chart.js, statistical analysis, data visualization
**Keywords:** `chart`, `analytics`, `visualization`, `statistics`, `percentile`, `MultiLineChart`, `BoxPlotChart`

#### Security & Authentication Agent (`security-authentication-agent`) 🔴
**Auto-invoke:** `packages/api/auth/` files, permissions, RBAC, rate limiting, session management, user roles
**Keywords:** `auth`, `authentication`, `authorization`, `permission`, `role`, `rbac`, `session`, `mfa`, `login`

#### OCR & Image Processing Agent (`ocr-image-processing-agent`) 🟡
**Auto-invoke:** `packages/api/ocr/` files, image upload, text extraction, measurement pattern recognition
**Keywords:** `ocr`, `tesseract`, `image processing`, `text extraction`, `photo upload`, `pattern recognition`

#### Data Import/Export Agent (`data-import-export-agent`) 🟠
**Auto-invoke:** CSV import/export, bulk operations, data transformation, athlete matching
**Keywords:** `csv`, `import`, `export`, `bulk`, `data transformation`, `athlete matching`, `validation`

#### Form & Validation Agent (`form-validation-agent`) 🟣
**Auto-invoke:** React Hook Form, Zod validation, form components, input validation
**Keywords:** `form`, `validation`, `zod`, `react hook form`, `schema validation`, `form state`, `submit`

#### API & Route Architecture Agent (`api-route-architecture-agent`) ⚪
**Auto-invoke:** `packages/api/routes/` files, REST API design, middleware, endpoint organization
**Keywords:** `routes`, `api`, `endpoint`, `express`, `middleware`, `request`, `response`, `REST`

#### UI Development Agent (`ui-development-agent`) 🎯
**Auto-invoke:** Building UI components with live visual feedback, shadcn/ui, Tailwind CSS, design system, accessibility, responsive design
**Keywords:** `build component`, `create ui`, `visual feedback`, `develop component`, `shadcn`, `tailwind`, `ui component`, `styling`, `a11y`

#### Performance Optimization Agent (`performance-optimization-agent`) 🟨
**Auto-invoke:** React Query optimization, database performance, render optimization, bundle size
**Keywords:** `performance`, `optimization`, `slow`, `cache`, `query optimization`, `bundle size`

#### Notification & Communication Agent (`notification-communication-agent`) 🩷
**Auto-invoke:** Email notifications, user invitations, password reset, alerts, templates
**Keywords:** `email`, `notification`, `invitation`, `alert`, `communication`, `password reset`, `notify`

#### UI Testing Agent (`ui-testing-agent`) 🎭
**Auto-invoke:** E2E testing, Playwright, user flows, browser testing, visual regression
**Keywords:** `e2e`, `end-to-end`, `user flow`, `browser test`, `playwright`, `visual test`

#### Visual Design Review Agent (`visual-design-review-agent`) 🎨
**Auto-invoke:** UI/UX review, WCAG accessibility, responsive design verification, design consistency
**Keywords:** `design review`, `accessibility`, `wcag`, `responsive`, `ui review`, `visual qa`, `a11y audit`

#### Feature Flag & Settings Agent (`feature-flag-settings-agent`) 🎛️
**Auto-invoke:** Feature flags, org/team settings pages, A/B testing, rollout strategies, settings inheritance
**Keywords:** `feature flag`, `feature toggle`, `a/b testing`, `rollout`, `org settings`, `feature configuration`

#### Dependency Management Agent (`dependency-management-agent`) 📦
**Auto-invoke:** npm audit, security vulnerabilities, dependency updates, breaking changes, package conflicts
**Keywords:** `npm`, `dependencies`, `package.json`, `npm audit`, `security vulnerability`, `npm update`

#### DevOps & Infrastructure Agent (`devops-infrastructure-agent`) 🚀
**Auto-invoke:** GitHub Actions workflows, CI/CD pipelines, GitHub releases, Railway deployments, repo settings, branch protection
**Keywords:** `github actions`, `workflow`, `ci/cd`, `pipeline`, `release`, `deploy`, `railway`, `production`, `staging`, `rollback`, `github issue`, `github project`, `branch protection`

#### Multi-Tenant Profiles Agent (`multi-tenant-profiles-agent`) 🏢
**Auto-invoke:** Org type profiles (College/HS/Club), white-labeling, tenant isolation, org-specific workflows
**Keywords:** `multi-tenant`, `org type`, `white-label`, `tenant isolation`, `college org`, `high school`, `branding`

#### Custom Metric Config Agent (`custom-metric-config-agent`) 📊
**Auto-invoke:** Dynamic metric definitions, custom test builders, sport-specific measurements, validation rules
**Keywords:** `custom metric`, `test configuration`, `validation rules`, `sport-specific`, `metric builder`

### Agent Usage Rules

1. **Proactive**: Auto-invoke agents when task keywords match
2. **Parallel**: Use multiple Task() calls for multi-domain tasks
3. **Context-Rich**: Include AthleteMetrics-specific context in prompts
4. **File-Based**: Auto-invoke when working with domain-specific files

### Task Patterns → Agent Triggers

| Task Type | Agent(s) |
|-----------|----------|
| TDD/test-first implementation, unit/integration tests | `test-driven-feature-agent` |
| `packages/shared/schema.ts` changes, migrations | `database-schema-agent` |
| Charts in `packages/web/src/components/charts/` | `analytics-visualization-agent` |
| `packages/api/auth/` files, permissions, RBAC | `security-authentication-agent` |
| `packages/api/ocr/` files, photo uploads | `ocr-image-processing-agent` |
| CSV import/export, bulk operations | `data-import-export-agent` |
| Forms, React Hook Form, Zod validation | `form-validation-agent` |
| `packages/api/routes/`, API endpoints | `api-route-architecture-agent` |
| UI component development, shadcn/ui, Tailwind | `ui-development-agent` |
| Performance issues, caching, query optimization | `performance-optimization-agent` |
| Email notifications, invitations | `notification-communication-agent` |
| E2E testing, user flows, Playwright | `ui-testing-agent` |
| Design review, WCAG compliance, UI/UX audit | `visual-design-review-agent` |
| Feature flags, org settings, A/B testing | `feature-flag-settings-agent` |
| npm audit, security vulnerabilities, dependency updates | `dependency-management-agent` |
| CI/CD, GitHub Actions, releases, Railway deployments, repo settings | `devops-infrastructure-agent` |
| Org types, white-labeling, tenant isolation | `multi-tenant-profiles-agent` |
| Custom metrics, sport-specific tests, metric builder | `custom-metric-config-agent` |
| Test strategy, coverage gaps, quality gates, bug triage | `qa-lead-agent` |
| Releases, changelogs, versioning, hotfixes, GitHub releases | `release-manager-agent` |
| API docs, ADRs, JSDoc, README, CLAUDE.md maintenance | `documentation-agent` |

## Git Workflow

### Branching Strategy

This repository uses a **develop → main** branching model:

```
feature/xyz ──┐
fix/abc ──────┼──► develop ──────► main
chore/123 ────┘
```

**Rules:**
1. **All feature branches** (`feature/*`, `fix/*`, `chore/*`, etc.) must open PRs against `develop`
2. **Only `develop`** may open a PR against `main`
3. **Never PR directly** from a feature branch to `main`

### Branch Naming Conventions

| Type | Pattern | Example |
|------|---------|---------|
| New feature | `feature/<description>` | `feature/athlete-dashboard` |
| Bug fix | `fix/<description>` | `fix/rbac-requirerole-bug` |
| Maintenance | `chore/<description>` | `chore/update-dependencies` |
| Documentation | `docs/<description>` | `docs/api-reference` |
| Refactoring | `refactor/<description>` | `refactor/auth-middleware` |

### Creating PRs

When creating a PR, always specify `develop` as the base branch:

```bash
# Create PR against develop (correct)
gh pr create --base develop --title "feat: add new feature"

# Never do this for feature branches
gh pr create --base main  # ❌ Wrong for feature branches
```

### Comparing Branches (Squash Merge Workflow)

This repository uses **squash merges** when merging `develop` → `main`. This keeps `main` clean (one commit per release) but means commit SHAs differ between branches.

**Important:** When checking what's different between `develop` and `main`, use the correct commands:

```bash
# ❌ MISLEADING - counts ancestor commits, not actual differences
git log main..develop --oneline | wc -l  # Shows 150+ commits even if branches are similar

# ✅ CORRECT - shows actual file/content differences
git diff main develop --stat              # Summary of changed files
git diff main develop                     # Full diff
```

**Why this matters:**
- `git log main..develop` lists commits reachable from `develop` but not `main`
- After a squash merge, individual commits remain "not in main" even though their *changes* are
- `git diff` compares the actual tree state, ignoring commit history

**When creating release PRs** (develop → main), always use `git diff` to assess the true scope of changes.

## Development Commands

### Core Development
- `npm run dev` - Start development server with hot reload
- `npm run build` - Build both frontend and backend for production
- `npm run start` - Start production server
- `npm run check` - Run TypeScript type checking
- `npm run db:push` - Push database schema changes to PostgreSQL

> **Note — peer-dep conflict:** `drizzle-orm >=0.44` declares optional React Native SQLite peer deps that conflict with this project's React 18. Run `npm install --legacy-peer-deps` (or `npm install --force`) when doing a fresh install. CI is unaffected (`npm ci` installs directly from the lockfile).

### Database Operations
- `npm run db:push` - Apply schema changes from `packages/shared/schema.ts` to database (development only)
- `npm run db:migrate` - Run drizzle migrations (0000-0013)
- `npm run db:migrate:manual` - Run manual SQL migrations (see `docs/MIGRATION_SYSTEM_REMEDIATION.md`)
- `npm run db:migrate:all` - Run all migrations (drizzle + manual)
- `npm run db:validate` - Validate migration safety before applying

#### Migration System Architecture

This project uses a **dual migration system**:

1. **Drizzle migrations (0000-0013)**: Applied via `npm run db:migrate`
   - Uses drizzle-orm's migrate() function
   - Requires both SQL files and snapshot JSON files
   - Tracked in `drizzle.__drizzle_migrations` table

2. **Manual SQL migrations** (see `docs/MIGRATION_SYSTEM_REMEDIATION.md`): Applied via `npm run db:migrate:manual`
   - Pure SQL migrations without drizzle snapshots
   - Applied using scripts/apply-manual-migrations.js
   - Tracked in `manual_migrations` table

**Why two systems?** The manual migrations were created without drizzle snapshot files and cannot be applied by drizzle's migrate() function. See `docs/MIGRATION_SYSTEM_REMEDIATION.md` for the current range, reserved numbers and history.

**For new migrations**: Always use drizzle-kit to generate migrations with proper snapshots:
```bash
npm run db:generate  # Generate migration from schema changes
npm run db:migrate   # Apply drizzle migrations
```

## Test-Driven Development (TDD) — Universal Policy

**CRITICAL**: TDD is the **default development process** for ALL code changes in AthleteMetrics — new features, bug fixes, refactors, and API changes alike. No production code is written before a failing test exists.

### The Red-Green-Refactor Cycle

Every change follows this cycle without exception:

```
1. RED    → Write a failing test that describes the desired behavior
2. GREEN  → Write the minimum code to make the test pass
3. REFACTOR → Clean up code while keeping tests green
```

### Test Layers

AthleteMetrics uses three test layers. Choose the **lowest layer** that adequately tests the behavior:

| Layer | Location | When to Use | Agent |
|-------|----------|-------------|-------|
| **Unit** | `packages/*/src/**/*.test.ts` | Pure functions, utilities, business logic | `test-driven-feature-agent` |
| **Integration** | `tests/integration/` | API routes, DB queries, service interactions | `test-driven-feature-agent` |
| **E2E** | `tests/e2e/` | User-facing workflows, full UI flows | `ui-testing-agent` |

### When Each Test Type Is Required

✅ **Unit tests ALWAYS required for:**
- New utility functions or helpers
- Business logic (calculations, transformations, validations)
- Zod schema changes
- Shared type guards or formatters

✅ **Integration tests ALWAYS required for:**
- New API routes or middleware
- Database query logic
- Authentication and permission logic
- Service layer functions

✅ **E2E tests ALWAYS required for:**
- New user-facing pages or routes
- New forms or data entry workflows
- New CRUD operations (Create, Read, Update, Delete)
- Authentication or authorization user flows
- Critical user workflows (signup, login, data import, etc.)
- Changes to existing user workflows

⚠️ **Usually Required:**
- UI component changes affecting user interaction (E2E or component test)
- API endpoint changes that impact frontend behavior (integration + E2E)
- Navigation or routing modifications (E2E)
- Form validation rule changes (unit + E2E)

❌ **Not Required:**
- Pure CSS/styling changes with no UX impact
- Internal refactoring with identical behavior (tests must still pass)
- Documentation updates

### TDD Workflow for Every Task

**Use `test-driven-feature-agent` for all development work:**

1. **Write failing test(s) first**
   - Unit test for the logic being added/changed
   - Integration test if an API route or DB query is involved
   - E2E test if user interaction is affected
   - Tests should fail because the behavior doesn't exist yet (not due to syntax errors)

2. **Implement minimum code to pass**
   - Write only what the test demands — no speculative code
   - Follow existing architectural patterns in this codebase

3. **Verify tests pass (green phase)**
   - Run relevant test suite(s) — see commands below
   - Fix any issues
   - Ensure tests are stable and not flaky

4. **Refactor**
   - Improve code quality, naming, structure
   - All tests must remain green

### TDD for Bug Fixes

Bug fixes MUST start with a **regression test** that reproduces the bug:

```
1. Write a test that FAILS because of the bug (proves the bug exists)
2. Fix the bug (minimum change)
3. Test now passes — bug is provably fixed and won't regress
```

### How to Invoke Test Agents

**Automatic (when keywords detected):**
- "implement feature with tests"
- "add e2e test for..."
- "test-first implementation"
- "fix bug in..."
- "add unit test for..."
- "write integration test for..."

**Manual invocation:**
```bash
# For TDD feature/fix development (all layers)
@claude use test-driven-feature-agent to implement [feature/fix] with tests

# For E2E testing specifically
@claude use ui-testing-agent to create E2E tests for [workflow]
```

### Test File Locations

- **Unit tests**: Co-located with source — `packages/*/src/**/*.test.ts`
- **Integration tests**: `tests/integration/[domain].test.ts`
- **E2E CRUD tests**: `tests/e2e/[entity]-crud.spec.ts`
- **E2E Workflow tests**: `tests/e2e/[workflow-name].spec.ts`
- **E2E Auth tests**: `tests/e2e/auth-flows.spec.ts`
- **E2E Permission tests**: `tests/e2e/permissions.spec.ts`

### Running Tests

```bash
# Unit + integration tests
npm run test

# Run tests in watch mode (during TDD)
npm run test:watch

# E2E tests against staging
npm run test:staging

# E2E tests against testing environment
npm run test:testing

# Specific E2E test file
npx playwright test tests/e2e/athlete-crud.spec.ts --config=playwright.staging.config.ts

# E2E with UI (debugging)
npx playwright test --ui --config=playwright.staging.config.ts
```

**Multi-Environment Setup**: See [TESTING_ENV_SETUP.md](TESTING_ENV_SETUP.md) for configuring the testing environment with credentials and database connection.

## Project Architecture

### Monorepo Structure
This is a full-stack TypeScript application organized as an npm workspaces monorepo:

- **`packages/api/`** (workspace: `@athletemetrics/api`) - Express.js backend API server
- **`packages/web/`** (workspace: `@athletemetrics/web`) - React frontend built with Vite
- **`packages/shared/`** (workspace: `@athletemetrics/shared`) - Shared types, schemas, and database definitions

Each workspace has its own `package.json` and `tsconfig.json` for proper dependency isolation and TypeScript configuration.

### Path Aliases
- `@/*` → `packages/web/src/*` (frontend components, pages, utils)
- `@shared/*` → `packages/shared/*` (database schema, types)
- `@assets/*` → `attached_assets/*` (static assets)

### Frontend Route Naming Conventions

The application follows a **flat route structure** without `/admin` prefixes for site-admin features. Security is enforced through middleware, not URL structure.

#### Current Route Structure

**Site Admin Features** (protected by `requireSiteAdmin` middleware):
- `/organizations` - Organization management
- `/user-management` - User account management
- `/wellness-templates` - Global wellness template library
- `/metrics` - Site-wide metric configuration
- `/benchmarks` - Site-wide benchmark configuration
- `/admin` - Site settings (AI model, wellness module toggle)

**Rationale:**
- **Security by Middleware**: The `requireSiteAdmin` middleware in `packages/api/middleware.ts` enforces permissions at the API level, making URL-based security unnecessary
- **Consistency**: All site-admin features use simple, descriptive names without prefixes
- **Clean URLs**: Shorter, more readable URLs improve UX and are easier to remember
- **The Exception**: `/admin` is retained for "Site Settings" specifically because it contains cross-cutting configuration (AI model, wellness module toggle) that affects all other admin features

#### Route Security Model

```typescript
// Backend: Protection via middleware (packages/api/routes/)
app.get('/api/site-settings', requireAuth, requireSiteAdmin, handler);
app.get('/api/organizations', requireAuth, requireSiteAdmin, handler);

// Frontend: Protection via auth context (packages/web/src/lib/auth.tsx)
if (!user?.isSiteAdmin) {
  return <Navigate to="/" />;
}
```

**Key Principles:**
1. **Never rely on URL structure for security** - Always use middleware
2. **Use flat, descriptive routes** - `/organizations` not `/admin/organizations`
3. **Protect routes at both API and UI levels** - Defense in depth
4. **Document exceptions** - `/admin` is an exception for historical reasons and site-wide settings

#### Adding New Site Admin Routes

When adding new site-admin features, follow this pattern:

```typescript
// ✅ CORRECT: Flat route with middleware protection
// Backend: packages/api/routes/new-feature-routes.ts
app.get('/api/new-feature', requireAuth, requireSiteAdmin, handler);

// Frontend: packages/web/src/App.tsx
<Route path="/new-feature" component={NewFeaturePage} />

// Frontend protection: packages/web/src/pages/new-feature.tsx
export default function NewFeaturePage() {
  const { user } = useAuth();
  if (!user?.isSiteAdmin) return <Navigate to="/" />;
  // ... rest of component
}

// ❌ INCORRECT: Don't use /admin prefix for new features
<Route path="/admin/new-feature" component={NewFeaturePage} />
```

#### Permission Middleware Module

The unified permission module in `packages/api/permissions/` provides consistent RBAC middleware:

```typescript
import {
  hasOrgRole,
  requireRole,
  requireOrgAccess,
  requireResourceAccess,
} from '../permissions';

// Role in the ROW's organization, checked in the handler (requirePermission / requireRole only see the session's
// primary organization, so they refuse a coach of another organization and admit an athlete there)
router.post('/teams', requireAuth, async (req, res) => {
  if (!(await hasOrgRole(req.session.user!, req.body.organizationId, 'coach'))) {
    return res.status(403).json({ message: 'Access denied - you must be an org admin or coach of this organization' });
  }
  // ...
});

// Role-based (minimum role level)
router.get('/coach-dashboard', requireAuth, requireRole('coach'), handler);

// Organization access (validates org membership)
router.get('/org/:orgId/data', requireAuth, requireOrgAccess(), handler);

// Resource-action based (granular control)
router.put('/athletes/:id', requireAuth, requireResourceAccess('athlete', 'update'), handler);
```

**Role Hierarchy (higher = more privileges):**
- `site_admin` (100) - Full system access
- `org_admin` (80) - Organization management
- `coach` (60) - Team and athlete management
- `athlete` (40) - Self-access only
- `guest` (20) - Read-only access

**Specialized Permission Helpers:**
- `canCreateMeasurementFor()` - Measurement creation authorization
- `canModifyMeasurement()` - Update authorization with verified check
- `canVerifyMeasurement()` - Verification authorization
- `canAccessLeaderboard(user, orgId)` - Coach-only analytics features, by the role in that organization
- `getOrgRole(user, orgId)` / `isMeasurementWriterRole(role)` - The caller's role in ONE organization
- `hasOrgRole(user, orgId, minRole)` - The caller's role in that organization is at least `minRole` (site admins always); team writes use it
- `isAthleteReader(user, athleteId)` - Coach / org admin in an organization the athlete belongs to (membership or team), or site admin; for coach reads of one athlete's data

**Measurement writes use the role in the row's organization, never `session.user.role`.** The session role is the
caller's role in their *first* organization (alphabetically by name), so for a user who is a coach in one organization
and an athlete in another it says nothing about the row being written. Resolve the row's organization, then use
`getOrgRole(user, thatOrgId)`: `site_admin` for site admins, the member's role there, `undefined` (no rights) for a
non-member or a personal row. For a create, `MeasurementService.resolveMeasurementOrganization()` gives the
organization the row will really belong to, and `createMeasurement(..., { expectedOrganizationId })` re-checks it inside
its transaction. Batch create and bulk delete are deliberately scoped to the primary organization, with the role and the
scope taken from that same organization.
Several teams of one organization give the row that organization, with no team. A staff-entered row that teams do not
decide (no team, or teams of several organizations) still gets an organization: pass
`authorizedOrganizationId` (batch, CSV and photo import do), used only when the athlete belongs to it now (not checked against the
measurement date); for a site admin's
entry, the athlete's only organization by the measurement date. The submitter's own rows get no such fallback. Older rows:
`scripts/backfill-measurement-organization.ts` (dry run by default, `--apply` writes).

**A result can have no team** (athlete on several teams, older device imports). Team statistics and the report team
filter use `countsForTeams` (`packages/api/utils/current-roster.ts`): a row with a team counts for that team only; a
verified row without one counts for the athlete's current teams in that organization.

**Migration Note:** `RoleManager.requirePermission()` and `RoleManager.requireRole()` are deprecated. Use the `permissions` module instead.

### Database Schema Architecture
The application uses Drizzle ORM with PostgreSQL and follows a normalized relational design:

- **Teams** - Sports teams with levels (Club, HS, College)
- **Players** - Athletes with personal details, sports, and contact info
- **PlayerTeams** - Many-to-many relationship allowing players on multiple teams
- **Measurements** - Performance data (10-yard fly time, vertical jump, agility tests)
- **Users** - Simple admin authentication

Key schema features:
- UUID primary keys for all entities
- Automatic full name generation from first/last name
- Age calculation from birth year and measurement date
- Support for array fields (sports, emails, phone numbers)
- Flexible player assignment (can exist without teams as "Independent Players")

### Authentication System
- Simple environment-based admin authentication
- Session management using Express sessions
- Protected routes on frontend with automatic login redirects
- Credentials: `ADMIN_USER` and `ADMIN_PASS` environment variables

**Session revocation rule:** any path that ends or narrows a user's access (deactivate, role change, membership removal, organization deactivation, password change) must revoke their sessions via `storage.revokeAllUserSessions` / `storage.revokeSessionsForUsers`, before the write. `requireAuth` / `requireSiteAdmin` re-check the users row on every request (`packages/api/auth/live-session.ts`: inactive, deleted, or password changed after login). Revocation works only with the Postgres session store (the memory-store fallback makes it a no-op; the per-request check still applies). Any route that reads `req.session.user` without `requireAuth` must call `verifyLiveSession(req)`.

**Minor birth date rule:** a user under 18 (per the birth date or birth year on file) must not change or clear their own birth date, whatever roles they hold; only staff who manage them, or a site admin, may correct it. This holds while they impersonate someone (`req.session.originalUser`) and for an invitation they sent to themself (exception: an invitation a site admin sent while impersonating records only the impersonated sender, so it counts as staff-entered). A minor with none on file may set it once. With neither a date nor a year on file, evidence of a minor (`isMinor`, a `coppaStatus` other than `not_applicable`, or a parent email on the account or athlete invitation) means the first date must be a real one under 18; otherwise staff enter it (a date entered or resent by staff through `PUT /api/athletes/:id` or the athlete CSV import also sets `isMinor`, never `coppaStatus`; staff clearing an under-18 date sets it too). With such evidence an adult cannot clear their own date either, as they could not enter it again. Do not erase that evidence: users cannot clear their own parent email while no birth date is on file (`refuseOwnParentEmailChange`), and a failed consent start keeps `isMinor`. **Known limits: birth dates are self-declared and unverified, so a new signup without evidence can enter any date (also after a refused invitation), and a child can still claim to be 13-17, which starts no consent.** Any route where users write their own birth date must check `isOwnBirthDateLocked` (`packages/shared/coppa-utils.ts`). Tests: `tests/integration/minor-birthdate-lock.test.ts`.

### OAuth Authentication
AthleteMetrics supports Google and Apple OAuth authentication via Passport.js as an **alternative login method** for athletes. Username/password remains the **primary authentication method**, with OAuth buttons offered as a convenience option.

**Architecture:**
- Passport.js strategies: `passport-google-oauth20`, `passport-apple`
- Session-based authentication (integrates with existing Express sessions)
- Email-based account linking with confirmation flow for security
- Password field is nullable to support OAuth-only users
- OAuth users can add password backup later in Account Settings

**Key Files:**
- `packages/api/auth/passport-config.ts` - Passport strategy configuration
- `packages/api/services/oauth-service.ts` - OAuth authentication logic and account linking
- `packages/api/routes/oauth-routes.ts` - OAuth route handlers (initiate, callback, linking)
- `packages/web/src/components/auth/oauth-buttons.tsx` - OAuth UI components
- `packages/shared/schema.ts` - OAuth fields: `googleId`, `appleId`, `oauthProvider`, etc.
- `packages/shared/migrations/0022_add_oauth_support.sql` - Database migration

**Environment Variables:**
- `GOOGLE_OAUTH_CLIENT_ID` - Google OAuth client ID from Google Cloud Console
- `GOOGLE_OAUTH_CLIENT_SECRET` - Google OAuth client secret
- `APPLE_OAUTH_CLIENT_ID` - Apple Sign In service ID
- `APPLE_OAUTH_TEAM_ID` - Apple Developer Team ID
- `APPLE_OAUTH_KEY_ID` - Apple Sign In key ID
- `APPLE_OAUTH_PRIVATE_KEY_PATH` - Path to Apple .p8 private key file

**Security Features:**
- CSRF protection via Passport state parameters (automatic)
- Email verification for account linking (prevents account takeover)
- Rate limiting: 10 OAuth attempts per 15 minutes per IP
- One-time use linking tokens with 1-hour expiry
- Trust OAuth provider's MFA/2FA (no duplicate MFA required)

**User Flows:**
1. **New OAuth user** → Creates account as "independent athlete" → Can join org via invitation
2. **Existing email account** → Sends confirmation email → User clicks link → Accounts linked
3. **Returning OAuth user** → Fast login via provider (3-5 seconds)
4. **Hybrid account** → Can login with either OAuth or password

**Documentation:** See `docs/OAUTH_AUTHENTICATION.md` for comprehensive setup guide, user flows, and future enhancements.

### Report Templates
Org-wide saved metrics + benchmark sets/picks + chart choices that prefill the report wizard; wizard step 6 accepts several benchmark sets. Manage page + editor at `/reports/templates`. See `docs/REPORT_TEMPLATES.md`.

### Report Access
**Rule: team and individual report reads (`GET /api/reports/:id`, generate, PDF) go through `resolveReportAccess` (`packages/api/routes/report-write-access.ts`). A writer (coach / org admin / site admin) of the report row's own organization has full access. A non-writer gets access only through a share to them, a share to their linked child, or as the creator of an individual report about themself, and only while that athlete is still a member of the report's organization; an individual report is then pinned to that athlete whatever `athleteId` is sent. Everyone else gets 404. For an individual report, a writer naming an athlete outside the report's organization gets 400, except the report's own configured athlete who has since left (team reports ignore `athleteId`). Any new route that reads reports must use it (eval rows keep `canAccessEvalRow` first).** The `GET /api/reports` list, `/api/my/reports`, its unread count and the parent's child report list follow the same rules; a non-writer creator may change or delete only their own individual report about themself. Tests: `tests/integration/report-access.test.ts`.

### Eval Report (AM-FEAT-019)
Coach-generated, family-facing PDF for one athlete at one evaluation event. Each generation is a saved `reports` row with `reportType = 'eval'` whose `config` holds the frozen `EvalReportModel`; snapshots, shares and public links reuse the existing report plumbing. Data is event-, athlete-, organization- and verified-only; derived metrics are recomputed from per-leg bests; age-group sets are single "Average" rows, so the comparison is above/below average and the PDF never prints tier names. No wellness data; MQI is a band word only.

**Rule: eval reports are `reports` rows gated by `canAccessEvalRow` (`packages/api/routes/eval-report-access.ts`): coach / org admin / site admin of the report row's own organization, otherwise 404. Any new route that touches reports must gate eval rows.** Eval `config` is immutable (only name/description editable); athletes reach an eval only through an explicit share.

**Key files:**
- `packages/api/services/eval-report/` - pure domain logic (`tier-match`, `selection`, `derived`, `balance`, `metric-key-map`, `template-keys`, `model`, `copy`); `model-guard.ts` fails `tsc` on wellness-named fields
- `packages/api/services/eval-report-service.ts` - loads inputs and assembles the model
- `packages/api/routes/event-report-routes.ts` - preview / save / defaults; `packages/api/routes/eval-template-routes.ts` + `services/eval-template-service.ts` - templates and org settings
- `packages/api/utils/eval-report-pdf.ts` - server-side jsPDF renderer (WinAnsi font only)
- `packages/shared/eval-report-config.ts`, `packages/shared/eval-template-schemas.ts` - Zod schemas
- `migrations/0153_add_eval_report_templates.sql` - number provisional; renumber at merge
- Web: `packages/web/src/components/events/EvalReportDialog.tsx`, `EventEvalReportsCard.tsx`, `EvalTemplatePicker.tsx`, `SaveEvalTemplateDialog.tsx`, `components/reports/EvalReportView.tsx`
- COPPA: `coppa-deletion-service.ts` (step 4c), `coppa-export-service.ts` (`evalReports`) and `profile-merge-service.ts` (step 8b) cover eval rows (test: `tests/integration/coppa-eval-reports.test.ts`); P4 (#560) adds the all-report-types under-13 share guard (`isUnder13OrUnknownDob` in `packages/shared/coppa-utils.ts`)

**Docs:** `docs/EVAL_REPORT.md` (guide, API, testing, troubleshooting, release gate), `docs/adr/ADR-002-eval-report-v2.md` (decisions), `docs/EVAL_REPORT_FOLLOWUPS.md` (open items). The eval E2E (`tests/e2e/eval-report.spec.ts`) is run locally until the E2E suite is green (#490).

### Athlete Coaching Notes (AM-FEAT-025)
A dated, organization-scoped log a coach keeps about an athlete (`athlete_notes`): body, observed date, optional category (`technique, effort, readiness, injury, mindset, goal, other`), optional event link, `flagged` pin. Add / edit / delete from the athlete profile card, plus quick-add from the dashboard and the command palette.

**Rule: only coach / org admin / site admin of the note's own organization may read or write a note; everyone else, including the athlete, gets 404. Roles come from `getOrgRole(user, note.organizationId)`, never `session.user.role`. Edit is author-only; delete is the author, an org admin of that organization, or a site admin. Any new route that reads notes must apply the same gate.** The under-13 COPPA data export includes notes (the parent's right to review what is held, same as per-report coach notes); that is not in-app visibility. Reports and AI insights do not read notes yet. When they do: only notes the coach picks, copied and frozen into the report, and `injury` / `readiness` notes never reach families or the AI (see the spec).

**Key files:**
- `packages/shared/schema/tables/athlete-notes.ts`, `packages/shared/athlete-notes.ts` (Zod), `migrations/0185_add_athlete_notes.sql` (number provisional; renumber at merge)
- `packages/api/routes/athlete-note-routes.ts` (GET also returns `writableOrganizations`: where a note can be added for this athlete)
- Child privacy: `coppa-deletion-service.ts` (step 6d), `coppa-export-service.ts` (`athleteNotes`), `profile-merge-service.ts` (step 8d); the table cascades on athlete and organization delete
- Web: `components/athlete/CoachingNotesCard.tsx`, `AddCoachingNoteDialog.tsx`, `add-note-dialog-provider.tsx`, `lib/athlete-notes-api.ts`
- Tests: `tests/integration/athlete-notes.test.ts`, `tests/e2e/athlete-notes-crud.spec.ts` (run locally until the E2E suite is green, #490)

### Sprint Form Reviews (AM-FEAT-028)
A coach posts a YouTube video review for one athlete (`athlete_form_reviews`): title, review date, optional sprint phase (`start, acceleration, transition, max_velocity, other`), focus cue, drill, summary and event link. The video is an unlisted YouTube link; the client sends a URL and the server derives the video id and rebuilds the stored URL (`youtubeVideoId`). Adding requires the "parent media release on file" checkbox (`mediaReleaseConfirmed`, literally true). The athlete is notified (push / email, toggles `pushFormReviews` / `emailFormReviews`).

**Rule: the athlete (`user.id === athleteId`, never a session athleteId or role) reads all their own reviews; coach / org admin / site admin of a review's own organization read and write them; everyone else, parents and teammates included, gets 404. Roles come from `getOrgRole(user, review.organizationId)`, never `session.user.role`. Edit is author-only; delete is the author, an org admin of that organization, or a site admin. Any new route that reads reviews must apply the same gate.** Reviews are technique-only: no injury, readiness, effort or attitude comments (the athlete sees them).

**Key files:**
- `packages/shared/schema/tables/athlete-form-reviews.ts`, `packages/shared/athlete-form-reviews.ts` (Zod, `youtubeVideoId`), `migrations/0189_add_athlete_form_reviews.sql` (number provisional; renumber at merge)
- `packages/api/routes/athlete-form-review-routes.ts` (GET also returns `writableOrganizations`), `services/athlete-form-review-service.ts`
- Child privacy: `coppa-deletion-service.ts`, `coppa-export-service.ts`, `profile-merge-service.ts`; the table cascades on athlete and organization delete
- Web: `components/athlete/FormReviewsCard.tsx` (`mode="coach"` on the athlete profile, `mode="athlete"` read-only first on `/my-dashboard`, "New" dot via localStorage), `AddFormReviewDialog.tsx`, `lib/athlete-form-reviews-api.ts`, toggles in `components/notifications/notification-preferences-card.tsx`
- Tests: `tests/integration/athlete-form-reviews.test.ts`, `components/athlete/__tests__/FormReviewsCard.test.tsx`, `components/athlete/__tests__/AddFormReviewDialog.test.tsx`, `lib/__tests__/athlete-form-reviews-api.test.tsx`, `tests/e2e/form-reviews-crud.spec.ts` (run locally until the E2E suite is green, #490)

**Run media (AM-FEAT-035):** a review may link a **session** (`session_date`) plus an optional **device run** (`run_id` = `calculationMetadata.runId`, checked against a verified measurement of that athlete, organization and date; browser-built run keys are never stored), and may carry a **kinogram** image instead of or as well as the video (a review keeps at least one). `include_on_reports` (default false, per item) opts it into the individual report; `report-run-media.ts` reads only opted-in items (newest 12; summary and drill never sent) with the same read gate. **Public report links carry the video items only** (frozen at link creation, `hasImage: false`); never kinograms. Kinograms live in a **private bucket** (`form-reviews/<orgId>/<reviewId>.jpg`), re-encoded without metadata, served only by `GET /api/athlete-form-reviews/:id/image` (the athlete, or a writer of the row's organization; parents do not see them in the in-app report yet). **Rule: every delete path deletes the object too** (route, athlete, user, organization, COPPA deletion, profile merge clash; `npm run media:sweep-orphans` for leftovers). Key files: `services/media-storage.ts`, `services/report-run-media.ts`, `migrations/0194_add_form_review_image.sql` (provisional), web `utils/run-reviews.ts` (`placeReviews`), `components/athlete/{RunReviewActions,KinogramButton,useRunReviews}.tsx`, `components/reports/RunMediaReportCard.tsx`; tests `tests/integration/form-review-images.test.ts`, `report-run-media.test.ts`. Spec: `bta-business/specs/AM-FEAT-035_run-media.md`.

**Docs:** `docs/FORM_REVIEWS.md`.

### Result Notes (AM-FEAT-033)
A status chip (Ahead / Near average / Behind) and one status sentence on each result row of eval reports and individual reports. Spec: `bta-business/specs/AM-FEAT-033_result-notes.md`.

**Rules:** bands come only from `packages/api/services/result-note.ts` (pure; template notes, no AI, no numbers). "Near" is within one typical error (`TYPICAL_ERROR`, provisional, only a few metric codes have one; others get no chip). Behind is neutral grey, never red. Wording follows the comparison: "age-group average" only for eval age-group matches, "benchmark" on individual reports (they include D1 sets and coach targets). Body measures, balance/asymmetry, MQI and codes without a vetted meaning never get a chip or an automatic note (`NO_NOTE_CODES`); on individual reports a coach may still write a note on them. The under-16 growth line is shown once per report by each renderer, never inside a note. Trends are shown only when the change beats the typical error and the tests are 28+ days apart.

**Storage and access:** eval notes are edited in the eval dialog and frozen into the saved model (`resultNotesOverride`, eval `config` stays immutable; eval reports have no AI, ADR-002). Individual notes are overrides in `reports.result_notes` (`{text, status, hidden?, editedBy, editedAt}`); an override whose stored `status` no longer matches the current band falls back to the automatic note and is flagged `stale`. A coach may write a note on **any metric with a result**: without a band the stored `status` is null and readers get it in the sparse `athlete.unratedNotes` (no chip), **never as a null band in `athlete.resultNotes`**. `resolveResultNotes` builds both maps for every reader. Every note passes the same wording check (body-weight words stay blocked). Stored notes apply only to the report's configured athlete, the raw `resultNotes` column is stripped for non-writers with `coachNotes`, and snapshots freeze only the automatic notes. The PATCH takes the `band` the coach saw (409 when it changed) and restamps `status` only when `text` is sent. `PATCH /api/reports/:id/result-notes` and `POST /api/reports/:id/result-notes/generate` (AI drafts, never saved by themselves): writer of the report row's own organization via `getOrgRole`, never `session.user.role`; everyone else 404; eval rows 400 after `canAccessEvalRow`. Public links merge saved notes live like insights. AI drafts need AI enabled and, for under-13 or unknown-DOB athletes, parental consent (fail closed); every drafted line passes `result-note-ai.ts` validation or the automatic note stays. COPPA: `result_notes` is in the data export and cleared on deletion.

**Key files:** `packages/api/services/result-note.ts`, `result-note-ai.ts`, `packages/shared/result-note-copy.ts`, `result-notes.ts`, `eval-report-config.ts` (`resultNotesOverride`), `migrations/0190_add_report_result_notes.sql` (number provisional), web `components/reports/ResultNote.tsx`, `ResultNoteEditor.tsx`, `ResultNoteDraftButton.tsx`, `components/events/EvalReportDialog.tsx`. Tests: `tests/integration/result-notes.test.ts`, `result-notes-generate.test.ts`, `eval-report-routes.test.ts`.

### MCP server (AM-FEAT-036)
`POST /mcp` (MCP Streamable HTTP, stateless) lets a coach's AI agent read data and push measurements, authenticated by personal API tokens (`Authorization: Bearer am_pat_...`, table `api_tokens`, only the SHA-256 hash stored). Off unless `MCP_ENABLED=true` (404 otherwise, read per request). Guide: `docs/MCP_SERVER.md`; spec `bta-business/specs/AM-FEAT-036_mcp-server.md`.

**Rules:** a token acts as its user and never as more: only organizations where `getOrgRole` says coach / org_admin AND the org admin switched `mcp_enabled` on (notice accepted, stored); never `session.user.role`; site-admin status gives nothing (the token user is built with `isSiteAdmin: false`). Athletes resolve through athlete memberships only. Org switches are respected (wellness needs `wellnessEnabled`, F-V needs `sprintFvEnabled`). Writes are plain measurements only, always unverified, `import_source = 'mcp'`, with no notification or achievements until a coach verifies them (`MeasurementService.bulkVerify` runs them then, one notice per athlete). Revoke every token of a user wherever a password is written (`revokeAllApiTokensForUser`). **Owner decisions that override earlier rules: no AI flag or parental-consent gate on MCP reads, and all coaching-note categories (injury, readiness) are readable.** Free text goes out in `untrusted*` fields.

**Key files:** `packages/api/mcp/{server,tools,access}.ts`, `services/api-token-service.ts`, `middleware/api-token-auth.ts`, `routes/api-token-routes.ts`, `services/measurement-create-auth.ts` (shared with `POST /api/measurements`), `services/athlete-note-service.ts`, `lib/api-token-revocation.ts`, `migrations/0196_add_api_tokens.sql` (number provisional; renumber at merge). Web: API tokens card, MCP switch in org-admin settings, `/pending-ai-entries`. Tests: `tests/integration/{api-tokens,mcp-server,measurement-bulk-verify-coach}.test.ts`, `tests/e2e/api-tokens-crud.spec.ts` (run locally until #490).

### Session Schedule (AM-FEAT-038)
Sessions that athletes sign up for, separate from Events. Built so far: the organization settings, the API gate, the tables, coach sessions with saved locations, pause / waiver marks / safety info per athlete, the roster with coach bookings, check-in and attendance history, the emails with their cancel link, programs with enrollment, changes, make-ups and removal, family booking with My sessions, the answers of families (Yes or No per date), and the public schedule page. Spec: `bta-business/specs/AM-FEAT-038_session-schedule-signup.md`.

**Rule: every session route must use `requireSessionsEnabled((req) => organizationId)` (`packages/api/middleware/require-sessions-enabled.ts`) with the organization of the ROW, plus its own role check.** It answers 404 when the row is unknown, Sessions is off, or the organization is deactivated. The public page also checks `publicPageEnabled`.

**Settings (`session_settings`, one row per organization, no row = defaults, everything off):** `GET` / `PUT /api/organizations/:id/session-settings`, org admin of that organization (`hasOrgRole`) or site admin (a deactivated organization: site admin only), otherwise 404. `PUT` replaces every setting and must send back the `updatedAt` it loaded (409 `code: "stale"` when someone saved since); Sessions needs a time zone and the public page needs a link name (also DB CHECKs). Waiver versions change only through `POST .../waiver-versions` (`everyoneMustSignAgain`, `expectedCurrentVersion`, same 409); a signed waiver counts when its version is at least `waiverOldestAcceptedVersion`.

**Add to calendar:** `packages/shared/session-calendar.ts` builds the entry for both the `.ics` file and the Google Calendar link (session emails, My sessions, the session page, the coach's session menu). One-time copies, no feed; never athlete names or booking counts in an entry (`docs/SESSION_EMAILS.md`).

**Coach sessions (`/api/organizations/:id/sessions?week=`, `/api/sessions/:id`, `.../session-locations`):** coach or org admin of the ROW's organization (`hasOrgRole`) or site admin, otherwise 404. **These answers hold addresses and booking counts: never reuse them for a family or the public page.** Every change locks the `training_sessions` row (a booking must lock it too) and writes `session_history` in the same transaction. Store the local date and times plus the organization's `time_zone`; Postgres derives `starts_at` / `ends_at`. Do not use the wellness schedule helper: it is an hour off near clock changes. Rules in `services/training-session-service.ts`: an ended session is locked, a cancelled one cannot be edited, delete only if no booking row ever existed and never for a program date, a change of the levels or the date is refused only while it would leave out a booked athlete who fitted before (`losesLevel`) or, for a removed level, while an evaluation request or invitation waits, fewer spots or a switch to coach-assigned keeps every booking, cancelling ends active bookings with `session_cancelled`. `GET /api/organizations/:id` returns `sessionsEnabled` for the menu. Web: `pages/sessions.tsx`, `pages/session-edit.tsx`, `components/sessions/{SessionForm,LocationsDialog}.tsx`, `lib/training-sessions-api.ts`; shared Zod in `packages/shared/training-sessions.ts`. Tests: `tests/integration/training-sessions.test.ts`, `tests/e2e/coach-sessions-crud.spec.ts` (run locally until #490).

**Repeating sessions (S4, M3, M5; `services/session-repeat-service.ts`, `packages/shared/session-repeats.ts`):** `POST /api/organizations/:id/session-repeats`, `POST .../session-repeats/clashes` (warning only), `GET /api/sessions/:id/repeat`, `POST .../repeat/{change,cancel,dates}`. Same access as coach sessions.
- **No rule is stored.** `repeatDates` expands the pattern in the browser, the coach unticks dates, and exactly the dates sent are created. They share `repeat_id`; `repeat_slot` is the weekly time (0-13), also after a move. Never on a program date (CHECK). No parent row and no foreign key: **every query on `repeat_id` also filters `organization_id`.** Copies made before 0209 are unlinked.
- **Lock order: `pg_advisory_xact_lock` on the repeat, then its sessions by id, then the athletes (`lockAthletesOf`), then the bookings.**
- A change for more than one date (`scope` later / all) asks first and saves with `planId`, like programs. Day and time, location, and spots go to the same weekly time; name, focus, and who books with hidden go to every one. Each of these groups is compared with the opened date and applied as one. A date with its own value keeps it unless `includeChanged`; one a family requested keeps time, location and booking; started, ended and cancelled dates never change (except the opened one, while it is under way). A new day stays in its Monday to Sunday week. The levels change one date at a time (compare them with `sameValue`, never `!==`).
- One `repeat_changed` email per family for dates that moved (or were published with them), `booked` when the athlete was only on drafts; other edits send none. Cancelling is all or nothing.
- Web: `components/sessions/{RepeatFields,RepeatDialogs,WeeklyTimesFields,change-dialog}.tsx`. `migrations/0209_add_session_repeats.sql` (provisional). Tests: `tests/integration/session-repeats.test.ts`, `tests/migrations/0209-session-repeats.test.ts`, `packages/shared/__tests__/session-repeats.test.ts`.

**Key files (settings):** `packages/shared/session-settings.ts` (Zod, used by form and API), `schema/tables/session-settings.ts`, `migrations/0198_add_session_settings.sql` (number provisional; renumber at merge), `packages/api/routes/session-settings-routes.ts`, web `components/sessions/SessionSettingsCard.tsx`. Tests: `tests/integration/session-settings.test.ts`, `tests/e2e/session-settings.spec.ts` (run locally until #490).

**Pause, waivers, safety info (one athlete in one organization):** `GET /api/athletes/:athleteId/session-info` (one entry per organization the viewer may see), `GET /api/organizations/:id/session-clearance`, and `PATCH .../session-status`, `PUT .../waiver`, `PUT .../safety-info` under `/api/organizations/:organizationId/athletes/:athleteId`.
- **"Athlete" in every session route is any member of the organization (athlete, coach or org admin): coaches and admins train too.** They follow the same level, consent and waiver rules, and appear in `session-clearance`; the rights over them are the ones below. Never filter on the athlete role here. **Nobody writes their own status, group, waiver or safety info, whatever their role, unless `isAdultOn`; without a date of birth someone else sets their group (`rightsOver`).**
- Pause, coach-set group and waivers: coach / org admin of that organization or site admin; the family never receives them. The group can be set only without a date of birth.
- **Safety info (`athlete_safety_info`: the emergency contact's name and phone, no medical notes by owner decision) is read by the person themself, a linked parent (active `parentAthleteLinks` row plus verified email, never the session role) and coaches / org admins who are members of that organization; a site admin without a role there does not see it. A minor cannot write it. Never put it in `session_history`, a log, an email, AI or MCP.** Drizzle errors contain the query parameters, so these routes log only the error code. A save sends back `updatedAt` (409 `code: "stale"`); 403 once parental consent is revoked or denied; each save that changes something writes a `user_updated` audit row with who and when, never what.
- Every write starts with `lockAthlete` (re-reads the athlete and locks the user and membership rows), so a deletion, merge or removal cannot race it.
- **The waiver is one yes/no tick, `PUT .../waiver { onFile, waiverVersion }` (`setWaiver`); the signed copy stays in Jotform.** Whoever ticks confirms it is signed, by a parent if the athlete was under 18 when it was signed; the app does not check that, so it cannot detect a waiver signed as a minor and ticked after turning 18. The page shows the current version next to the tick, and a tick needs that version (409 `code: "stale"`), an untick does not. Setting what is already set writes nothing. A tick inserts a `waiver_records` row, an untick voids every live one; a record is never edited. On file (`isWaiverOnFile`) = not voided, version at least `waiverOldestAcceptedVersion`, and `signed_by_guardian` or an adult athlete on `signed_on`. A ticked row has no signer or copy location, and **`signed_on` is the day of the tick: never show it as the signing date** (the COPPA export says so in `waiversNote`). `signed_by_guardian` of a ticked row is the age known that day, not who signed. The roster's `canMarkWaiver` follows the route's rule (`mayWriteAbout`).
- **Levels: a session or program has one or more (`levels`), and takes an athlete who fits one of them by age on the session date: Middle school 14 or under, High school 14 to 18, Adult 18 or over. `fitsLevels` / `levelsOn` in `packages/shared/session-bookings.ts` are the only rule. Never use the graduation year for it.** Without a date of birth, the group a coach set counts: adult is Adult, youth is both school levels. A family is refused (`wrong_level`); a coach may confirm. Consent, waivers and who books (parent or athlete) follow age 18 only (`isAdultOn`), never the level. Compare levels with `sameValue`, never by order.
- Use `isAdultOn(athlete, date)` for under or over 18 and `sessionClearance()` for cleared / paused / needs consent / needs age group (`packages/shared/session-athletes.ts`).
- Files: `services/session-athlete-service.ts`, `routes/session-athlete-routes.ts`, `migrations/0200_add_waiver_void.sql` (provisional), web `components/sessions/AthleteSessionCard.tsx`. Tests: `tests/integration/session-athletes.test.ts`, `tests/e2e/session-athletes.spec.ts` (run locally until #490).

**Roster, bookings, check-in:** `GET /api/sessions/:id/roster`, `POST .../bookings`, `POST .../bookings/:bookingId/remove`, `PUT .../bookings/:bookingId/check-in`, `PUT .../attendance-done`, and `GET /api/organizations/:id/athletes/:athleteId/session-attendance`. Coach / org admin of the ROW's organization or site admin, otherwise 404.
- **Only `services/session-booking-service.ts` may add or end a booking (`bookAthlete`, `endBooking`, `endBookings`); family booking, programs and emails must use it.** An ended booking keeps its row and a reason; booking again inserts a new row.
- **Any path that ends an athlete's membership or parental consent must call `endFutureBookings(tx, athleteId, reason, ...)` in the same transaction; it ends program enrollments and weekly times too** (remove from organization, user deletion, consent denied or revoked). **A role change is not leaving: a member in any role keeps bookings.** History is kept. Two accounts of one athlete becoming one keep the bookings: `mergeAthleteSessionData` moves them (profile merge: every organization; a membership request linked to an existing athlete: that organization only). **Call `lockUsersAndMemberships` first in that transaction, and never use SERIALIZABLE there: its snapshot is older than the lock, so it misses a booking it waited for.**
- **Lock order: `training_programs`, then `training_sessions` (several: by id), then the athlete (`users`, `user_organizations`), then `session_bookings`.** The session lock is `FOR NO KEY UPDATE` (`lockSession`): `FOR UPDATE` also blocks the foreign key check of another transaction's insert and deadlocks. `deleteUser` locks the user row first and is READ COMMITTED on purpose.
- A coach may go past a full session, another level (`wrong_level`), a pause and a missing parent email, after a 409 `code: "needs_confirmation"` with `warnings`, sent back as `accept` and stored in `overrides`. Never past consent, a missing age (no birth date and no group set) or membership (`bookingBlock`).
- Check-in opens 60 minutes before the start and stays open for corrections. It needs a waiver on file only when the organization requires one; the missing-waiver count is always shown. Undo a check-in before removing the athlete. `attendanceOutcome` tells "attendance not taken" from "not checked in". `session_history` holds the earlier values as ids and times, never names or contacts.
- A session cannot move to a date on which a booked athlete no longer fits its levels. An athlete a coach added past the level (`wrong_level` in `overrides`) never stops a change and is never ended by one.
- Files: `packages/shared/session-bookings.ts`, `services/session-roster-service.ts`, `services/session-changes.ts`, `routes/session-roster-routes.ts`, web `pages/session-roster.tsx`, `components/sessions/{AddAthleteDialog,AthleteCardDialog,AttendanceSection,SessionActionsMenu}.tsx`, `lib/session-roster-api.ts`. Tests: `tests/integration/session-roster.test.ts`, `tests/e2e/session-roster.spec.ts` (run locally until #490).

**Emails and the cancel link:** `session_email_outbox` rows are written by `queueFamilyEmails` / `queueCoachEmails` in the transaction of the change (`bookAthlete`, `endBooking`, `endFutureBookings`, `updateSession`, `updateLocation`, `cancelSession`) and sent every minute by `jobs/session-email-job.ts`.
- **Never send a session email directly, and never put an athlete's name (family emails), medical notes or an emergency contact in one.** A row holds ids plus what cannot be read later (earlier time and address, the coach's line); the text is made at send time, and an email that is no longer true, or whose address is no longer a recipient, is dropped.
- Recipients (`familyAddresses`): an adult; a minor and any parent email on file; only the parent when the athlete is or may be under 13, consent was revoked, or both have the same address. `hasParentEmail` is a booking rule only, never use it for mail. Invented addresses (`isPlaceholderEmail`) are skipped.
- **Only verified addresses get session email, checked at send time (`services/verified-address.ts`); there is no fallback.** `users.isEmailVerified` belongs to the account, so it is never proof of an address. Proof is a redeemed verification link for that address, a Google or Apple sign-in with it, or for a parent the confirmed consent for that child. An accepted invitation alone is not proof. A person without a verified address gets nothing. When a family cancels on the day: every coach and org admin, for every cancellation that still stands when it is sent (repeats are capped by the family's limit of 10 cancellations per 15 minutes).
- A minor's own copy waits from 21:00 to 7:00 in the organization's time zone (`afterNight`), except a change to a session that starts within 12 hours.
- At most once: a row is claimed (`gave_up_at` set, committed) before it is sent, so two servers never send the same one. A refused email, or one whose server stopped while sending (taken over after 10 minutes), is tried at most 6 times and within 23 hours, with the row id as idempotency key (the provider remembers a key for 24 hours). Only a "cancelled" email still goes out after Sessions is switched off. Logs hold the row id only.
- A draft sends nothing until it is published. Only a new date, time, location or address sends "changed"; the instants are compared, so a time zone that moves the start counts.
- **Sender name:** every session email is from `"<organization> via AthleteMetrics"`; `SessionEmailContent.organizationName` is required, and `EmailService.fromHeader` cleans it for the header.
- **Coach message (`message`, `POST /api/sessions/:id/messages`, `messageRoster`):** one text to the families of everyone booked on one session; replies go to the sender's verified address. A minor's copy goes out only after the parent's was sent, has no reply address, and the account of the athlete or of another minor never proves the parent address (`notByAthlete`). The text lives only in the outbox `payload.note`; **never write the text or a name to `session_history`** (it has the count, for the limit of 5 per session in 24 hours). See `docs/SESSION_EMAILS.md`.
- `bookAthlete` sends nothing when `enrollmentId` is set: `enrollAthlete` queues one "enrolled" email with every date and its own cancel link. `deleteUser` removes the unsent rows after it ends the bookings.
- **Answer and cancel links (`/session-reply?token=`, `/cancel-booking?token=`, `routes/session-cancel-link-routes.ts`):** signed out, only the SHA-256 hash is stored (`session_cancel_tokens`), the token travels in the body, looking up changes nothing, only a POST answers or ends one booking (actor `email_link`, body `{ token, bookingId, ... }`). A link opens its own booking; only the link of a `weekly` email opens more: the dates that email had when it was sent (`payload.sentBookingIds`, never `bookingIds`), and it must name one (for any other link `bookingId` may be left out). **The page never shows an address, or a date the athlete was taken off (only `session_cancelled` and `cancelled_by_family` are shown): that session may have changed since.** 30 requests per 15 minutes per link and IP, and 300 per IP. Every link that does not work gets the same 404, also when the address its email went to is no longer that of the same recipient (parent or athlete) or no longer verified (`stillReaches`). It stops at the start of the session.
- Files: `services/session-email-service.ts`, `migrations/0201_add_session_cancel_tokens.sql` (provisional), web `pages/cancel-booking.tsx`. Tests: `tests/integration/session-emails.test.ts`, `services/__tests__/session-email-time.test.ts`, `tests/e2e/session-emails.spec.ts` (run locally until #490).

**Programs:** `GET` / `POST /api/organizations/:id/programs`, `GET` / `PUT` / `DELETE /api/programs/:id`, `POST .../retire`, `POST .../enrollments/preview`, `POST .../enrollments`, `POST .../enrollments/:enrollmentId/{remove,weekly-times,weekly-times/preview}`, `POST .../weekly-times/:weeklyTimeId`, `POST .../make-ups`. Coach / org admin of the ROW's organization or site admin, otherwise 404.
- A weekly time is a `session_series` row; an enrollment (`program_enrollments`) holds the athlete's own start and end (`end_date` and `ended_on` are the first day without them), and `session_standing_spots` their weekly times. Both tables are for programs only.
- **A program date is a `training_sessions` row created at the first enrollment that needs it, unique by `(series_id, series_week)` with the Monday of its first date. Always look it up by that key, so a moved or cancelled date is never created again.**
- `previewEnrollment` and `enrollAthlete` run the same `planEnrollment` under the same locks. The save sends back `planId` (a hash of what the coach saw); when anything changed it writes nothing and answers 409 `code: "plan_changed"` with the new `plan`. Each full date needs an answer (`fullDates`: add, skip, or another weekly time that week).
- A coach may continue past full dates, dates of another level (`wrongLevel` on the date), a pause, a missing parent email and a second program; never past consent, a missing age, membership or an overlapping enrollment in the same program. Past and cancelled dates and dates moved out of the period are skipped and listed, never made up.
- A renewal sets `to_date` on the earlier open weekly time of that athlete and series (one open row per pair).
- **Changes (`services/program-changes-service.ts`), one email per family, past dates untouched:**
  - A weekly time of the program (G14) changes from a week on: a new `session_series` row with `starts_on` and `replaces_series_id`, the old one gets `ends_on`. The existing sessions MOVE to the new row and keep their id, so bookings, family cancellations, removals and cancel links survive. A date a coach moved alone stays. Everything that lists or chooses weekly times works per lineage (`groupId`, the first row of the chain); `inForce` says which row covers a week.
  - One athlete's weekly times (G8): `weekly-times/preview` then `weekly-times`, with `planId` and `fullDates` like enrolling. The end date and make-ups stay; a date the family cancelled or a coach removed is never booked again by it.
  - Make-up (G9): only for a cancelled date, one each (`makeup_for_session_id`); places who was booked on it and is still enrolled, also after their end date. Removal (G10): from a day on, make-ups too; checked-in dates and other sessions stay.
  - The make-up and weekly time routes answer without saving when no `planId` is sent; with the `planId` of that answer they save (`confirmed`, which runs the real change and rolls it back for the preview).
- After the first enrollment only the name and the public mark can change on the edit page, and they reach the dates to come. Delete only a program nobody was ever enrolled in; otherwise retire.
- Files: `packages/shared/training-programs.ts`, `services/{training-program-service,program-changes-service}.ts`, `routes/training-program-routes.ts`, web `pages/{programs,program-detail,program-edit}.tsx`, `components/sessions/{ProgramForm,EnrollDialog,ProgramChangeDialogs}.tsx`. Tests: `tests/integration/training-programs.test.ts`, `tests/e2e/programs-crud.spec.ts` (run locally until #490).

**Family booking and My sessions:** `GET /api/my/session-access` (for the menu), `GET /api/my/session-schedule`, `GET /api/my/sessions/:id`, `GET /api/my/session-bookings`, `POST /api/my/sessions/:id/bookings`, `POST /api/my/session-bookings/:id/cancel`. Web `/my-sessions`, `/my-sessions/schedule`, `/my-sessions/:id`.
- **The caller acts for themself and for each linked child (`familyOf`: active link plus verified email, read on every request), whatever other role the account holds. Never `session.user.role`, and nothing for a coach, org admin or site admin as such. Everything else is the same 404.** There is no separate switch: when Sessions is on, that organization's families can see and book.
- **A family answer never holds another athlete, how many are booked, the spots, or why an athlete is not cleared ("Contact your coach.") or why a coach or the system ended a spot (`no_longer_booked`). It does show the levels of the session, and says when an athlete does not fit them. The address only with an active booking.** Drafts, and drafts that were cancelled, do not exist for a family; a hidden session exists only for the athletes on it, and a cancelled one for the athletes who were booked. Never reuse the coach's queries here.
- `familyRefusal` in `session-booking-service.ts` is the one place that decides whether a family may book; the schedule and booking both use it.
- Files: `packages/shared/family-sessions.ts`, `services/family-session-service.ts`, `routes/family-session-routes.ts`, web `pages/{my-sessions,my-sessions-schedule,my-session}.tsx`, `components/sessions/{useCancelSpot,FamilySessionsError}.tsx`, `lib/family-sessions-api.ts`. Tests: `tests/integration/family-sessions.test.ts`, `pages/__tests__/family-sessions.test.tsx`, `tests/e2e/family-sessions.spec.ts` (run locally until #490).

**Is the athlete coming? (`session_bookings.reply`, Yes or No)** `POST /api/my/session-bookings/:id/reply` and `POST /api/public/session-cancel/reply`, both with the `startsAt` that was shown (409 `code: "time_changed"` when the session moved).
- **Only `setReply` (`services/session-booking-service.ts`) may write a later answer. A No keeps the spot and frees nothing.** Until the start or the check-in. The same answer twice writes nothing. It never touches `training_sessions.updated_at`, and its history (`replied`) has the answers only.
- **A program date (`training_sessions.program_id` is set, whatever the enrollment) takes Yes or No, and a family cannot cancel it: `endBooking` answers 409 `answer_instead`. Any other session takes Yes, or the family cancels the spot (409 `cancel_instead` for a No).**
- **An answer counts only for one start time (`reply_starts_at`). Always read it with `currentReply` / `currentReplySql`, never the `reply` column alone:** a moved session, also through a new time zone, has no answer again.
- `bookAthlete`: a family that signs up starts as Yes, and so does an evaluation the family asked for; whoever a coach places, enrolls or gives a make-up starts without an answer.
- Coaches see the answer beside each name on the roster (ordered by name) and counts of active bookings (`CoachSessionView.replies`). **Never in a family answer.** A No for a session today emails the coaches (`said_no`, once per coach, booking and start time; dropped when the session moved or the answer changed, and a later No queues it again). `attendanceOutcome` says `said_no` when nobody checked the athlete in; a check-in and an end reason win.
- **Weekly email (`weekly`, `queueWeeklyEmails`), only with `SESSION_WEEKLY_EMAIL_ENABLED=true`:** Sunday 16:00 to 21:00 in the session's time zone, one per athlete and recipient, about every date of the coming week without an answer. It has the place of each date and the waiver link, so whoever got a Monday program date in it gets no reminder for that date, answered or not (details in `docs/SESSION_EMAILS.md`). With the switch off, queued ones are dropped too. No reminder after a No.
- Say "Sign up" / "Signed up" on family screens and in family emails, not "Book" / "Booked"; the code and the coach pages keep "booking".
- Files: web `components/sessions/ReplyButtons.tsx`, `pages/cancel-booking.tsx` (both links). `migrations/0214_add_booking_reply.sql` (provisional). Tests: `family-sessions`, `session-emails` and `session-roster` in `tests/integration/`, `tests/migrations/0214-booking-reply.test.ts`.

**Public schedule page (`/schedule/:slug`, `GET /api/public/schedules/:slug`, no sign-in):** needs Sessions on, the public page on and an active organization; anything else is the same 404. 120 requests per 15 minutes per IP.
- **The answer holds only what `packages/shared/public-schedule.ts` names. Never add a name, a count, the spots, the address, or a hidden, draft or cancelled session, and never reuse a coach or family query: the columns are listed in `routes/public-schedule-routes.ts` on purpose.** The levels of a session are shown on purpose. A coach-assigned session always reads "Coach placement", also when full.
- Both the page and its data send `X-Robots-Tag: noindex, nofollow`. Do not block the page in robots.txt: a crawler must be able to read the header.
- **Return after sign-in (F2):** "Sign in to sign up" goes to `/login?redirect=/my-sessions/:id`. Google and Apple carry the path in the OAuth `state` (the session cookie is SameSite=Strict, so the callback arrives without it). The state can be written by anyone: `sessionPage` in `oauth-routes.ts` follows only `/my-sessions`, `/my-sessions/schedule` and `/my-sessions/<uuid>`. Never widen it to a general same-origin check. The first 64 characters of the state are the login CSRF check (`auth/oauth-state.ts`, matched against a signed cookie); never remove `requireOAuthState`. Only the return path appended after them is unprotected.
- Web: `pages/public-schedule.tsx`, `lib/public-schedule-api.ts`, the link to copy in `SessionSettingsCard.tsx`. Tests: `tests/integration/public-schedule.test.ts`, `routes/__tests__/oauth-return.test.ts`, `tests/e2e/public-schedule.spec.ts` (run locally until #490).

### Data Import/Export
- CSV import with comprehensive validation and preview
- Support for matching existing players or creating new ones
- Bulk data operations with error reporting
- Export functionality for analytics data

## Technology Stack

### Frontend
- React 18 with TypeScript and functional components
- Vite for development and building
- Tailwind CSS + shadcn/ui component library
- Wouter for client-side routing (not React Router)
- React Query (@tanstack/react-query) for server state
- React Hook Form + Zod for form handling and validation
- Chart.js via react-chartjs-2 for data visualization

### Backend
- Express.js with TypeScript
- Drizzle ORM with Neon PostgreSQL serverless
- Session-based authentication (not JWT)
- Multer for file uploads
- CSV parsing for bulk imports

### Server Architecture
The application runs as a **single-process Node.js server** without clustering:

- **No Socket Reuse**: The `reusePort` option is intentionally not used because this application runs as a single process. The `reusePort` option is only beneficial when running multiple Node.js processes that need to bind to the same port (Linux-only feature).

- **Load Balancing Strategy**: For production deployments requiring horizontal scaling, use **external load balancers** rather than Node.js clustering:
  - **Cloud Load Balancers**: AWS ALB/NLB, Google Cloud Load Balancing, Azure Load Balancer
  - **Reverse Proxies**: Nginx, HAProxy, Traefik
  - **Container Orchestration**: Kubernetes Services (automatic load balancing across pods)
  - **Platform Services**: Replit's autoscale deployment handles load balancing automatically

- **Port Configuration**: The application uses two ports:
  - **Port 5000**: Main HTTP server (API + client), configured via `PORT` environment variable
  - **Port 43479**: Replit development proxy for external access (port 80), automatically configured by Replit platform

- **Why Single Process Works**: Node.js's event loop efficiently handles concurrent connections without multi-process clustering. Most I/O operations (database queries, API calls) are non-blocking, allowing thousands of concurrent connections on a single process.

### Development Notes
- **TDD is mandatory**: Write failing tests before writing production code — always. See the TDD policy section above.
- All database operations use Drizzle ORM - no raw SQL
- **Event dates are calendar dates stored as UTC midnight** (`events.start_date`/`end_date`). Show and compare them with `toCalendarDate()` / `isCalendarDatePast()` / `isCalendarDateFuture()` from `packages/web/src/utils/date-utils.ts` (web) or `timeZone: 'UTC'` (server); never `new Date(x)` + `format()` directly, which shows the previous day west of UTC.
- Forms use React Hook Form with Zod schemas from `shared/schema.ts`
- UI components are from shadcn/ui - check existing patterns before creating new ones
- Authentication state is managed through React Context in `lib/auth.tsx`
- Database connection uses Neon serverless with WebSocket support
- **Before writing custom code, always search for and suggest relevant open-source libraries or packages that could solve the problem.**

### Performance Metrics Supported
- FLY10_TIME (10-yard fly time in seconds)
- VERTICAL_JUMP (vertical jump in inches)
- AGILITY_505_M / AGILITY_505_YD (5-0-5 agility test in seconds, meters / yards protocol)
- AGILITY_5105 (5-10-5 agility test in seconds)
- T_TEST (T-test agility in seconds)
- DASH_40YD (40-yard dash in seconds)
- TOP_SPEED (top speed in mph)
- RSI (Reactive Strength Index)

### Environment Variables Required
- `DATABASE_URL` - PostgreSQL connection string
- `ADMIN_USER` - Admin username (defaults to "admin")
- `ADMIN_PASS` - Admin password (defaults to "password")
- `SESSION_SECRET` - Session encryption key

### Optional Environment Variables
#### Analytics Rate Limiting
- `ANALYTICS_RATE_WINDOW_MS` - Rate limiting window in milliseconds (default: 900000 / 15 minutes)
- `ANALYTICS_RATE_LIMIT` - Maximum requests per window (default: 50)
- `ANALYTICS_RATE_LIMIT_MESSAGE` - Custom rate limit message (default: "Too many analytics requests, please try again later.")

#### Upload Rate Limiting
- `UPLOAD_RATE_LIMIT` - Maximum file uploads per 15-minute window (default: 20)

**Security Note**: Upload rate limiting protects against abuse of CSV import and photo upload endpoints. The default of 20 uploads per 15 minutes balances legitimate use with DoS protection.

#### File Upload Security
- `MAX_CSV_FILE_SIZE` - Maximum CSV file size in bytes (default: 5242880 / 5MB)
- `MAX_IMAGE_FILE_SIZE` - Maximum image/PDF file size in bytes for OCR (default: 10485760 / 10MB)
- `MAX_CSV_ROWS` - Maximum number of rows in CSV import (default: 10000)

**Security Note**: File upload endpoints validate both MIME types and file extensions to prevent malicious file uploads. Row limits prevent memory exhaustion from large CSV files. For production deployments, consider integrating virus scanning middleware (e.g., ClamAV).

#### MCP server
- `MCP_ENABLED` - Set to "true" to serve `POST /mcp` (default: off, 404). See `docs/MCP_SERVER.md`.

#### Weekly session email
- `SESSION_WEEKLY_EMAIL_ENABLED` - Set to "true" to email families on Sunday from 16:00 which sessions of the coming week need an answer (default: off, read on every run of the job). See `docs/SESSION_EMAILS.md`.

#### Kinogram storage
- `BUCKET_ENDPOINT`, `BUCKET_NAME`, `BUCKET_ACCESS_KEY_ID`, `BUCKET_SECRET_ACCESS_KEY` - Private S3-compatible bucket (Railway bucket) for form-review kinogram images. Unless all four are set, image upload answers 503 and everything else works. The bucket must stay private: images are served only through `GET /api/athlete-form-reviews/:id/image`.
- `BUCKET_REGION` - Region for the S3 client (default: `auto`)
- `MAX_KINOGRAM_FILE_SIZE` - Maximum kinogram upload in bytes (default: 5242880 / 5MB)
- See `docs/FORM_REVIEWS.md` (key layout, privacy rules, orphan sweep `npm run media:sweep-orphans`).

#### General API Rate Limit
- `API_RATE_LIMIT` - Per-user (anonymous: per-IP) requests per 15 minutes across all `/api` routes (default: 600). Must be a positive integer, otherwise the default applies. Route-specific limiters are separate.
- `ATHLETE_RATE_LIMIT` - Requests per 15 minutes per IP on `/api/athletes` routes (default: 100)

#### Rate Limiting Bypass (Development Only)
- `BYPASS_ANALYTICS_RATE_LIMIT` - Set to "true" to bypass analytics rate limiting for site admins (default: false)
- `BYPASS_GENERAL_RATE_LIMIT` - Set to "true" to bypass general API rate limiting (default: false)

#### Auth Rate Limits
- `POST /api/auth/login`: 20 **failed** attempts per 15 minutes per IP (`skipSuccessfulRequests`, so successful logins are not counted).
- `POST /api/auth/forgot-password`: 5 requests per 15 minutes per IP, counting all requests (it sends email), in its own bucket.
- `POST /api/auth/validate-reset-token` and `POST /api/auth/reset-password`: 20 requests per 15 minutes per IP, counting all requests, in a bucket shared by those two endpoints only (both answer 200 for a bad token, so failures cannot be told apart; tokens are high entropy, so this is a backstop that leaves room for page reloads).
- The three limiters are built by `createAuthRateLimiters` in `packages/api/middleware/auth-rate-limiters.ts` and wired in `packages/api/routes/auth-routes.ts`.
- **Per-account lockout** (separate from the IP limiters): 5 password attempts, then the account is locked for 15 minutes (HTTP 423). It is keyed on the user ID, not the email, so accounts without an email and accounts that share an email are handled correctly. The attempt is reserved atomically in the database BEFORE the password is compared (`AuthSecurity.reserveLoginAttempt`, `storage.registerLoginAttempt`), so concurrent guesses cannot exceed the limit. A correct password during the lock is rejected; a successful login resets the counter. It applies to both `/api/auth/login` and `/api/enhanced-auth/login`. Wrong MFA codes and wrong backup codes count as failed attempts; a correct password that still needs an MFA code (or is stopped by an unverified email or deactivated organization) gives its attempt back, including undoing the lock if that attempt set it. The count resets only on a successful login or when the lock expires (there is no time decay). A successful password reset clears an active lock. 423 responses still count toward the per-IP failure budget of the login limiter.
- `/api/enhanced-auth/{login,forgot-password,validate-reset-token,reset-password}` keep their own separate limiter of 5 requests per 15 minutes per IP (`packages/api/routes/enhanced-auth.ts`); it is not shared with the `/api/auth/*` buckets above.
- `/api/enhanced-auth/request-email-verification`: 5 emails per hour per account and 5 per hour per target address (the address can be a stranger's).
- Invitation acceptance (`packages/api/routes/invitation-routes.ts`) has its own limiter.

**Security Note**: Rate limiting bypasses are disabled by default and automatically disabled in production environments (NODE_ENV=production) regardless of environment variable settings. This provides an additional safeguard against accidental security vulnerabilities in production deployments.

### Railway Configuration

#### Deployment Configuration (`railway.json`)
- **Healthcheck Timeout**: 90 seconds (reduced from 300s)
  - **Rationale**: Express server typically starts in 5-15s, Neon WebSocket connection takes 2-5s
  - **Safety Margin**: 90s provides 6x safety margin for cold starts
  - **Platform Alignment**: Railway's default timeout is 100s, so 90s aligns with platform limits
  - **Documentation**: See `railway.json` for current configuration

## UI Screenshot Verification (REQUIRED)

When any code change affects the UI (new components, layout changes, styling updates, page modifications, etc.), you **MUST** capture screenshots of the affected pages/components before finishing.

### How
1. Use Playwright to launch the app and screenshot the affected views:
   ```ts
   import { chromium } from 'playwright';
   const browser = await chromium.launch();
   const page = await browser.newPage();
   await page.goto('http://localhost:5173/affected-route');
   await page.screenshot({ path: 'screenshots/<descriptive-name>.png', fullPage: true });
   await browser.close();
   ```
2. Or use the existing Playwright test infrastructure with `page.screenshot()`.
3. Save screenshots to `screenshots/` in the project root (create the dir if needed).
4. Name them descriptively: `screenshots/dashboard-new-chart.png`, `screenshots/athlete-profile-mobile.png`, etc.
5. Include both desktop (1280×720) and mobile (375×667) viewports if the change is layout-related.

### When
- Any new UI component or page
- Any change to existing component layout, styling, or behavior
- Any responsive/mobile changes
- Theme or color changes

### What to capture
- The full page showing the change
- Before/after if modifying existing UI (screenshot the current state first)
- Multiple viewports if layout-related

This is a manual convention — there is no CI automation enforcing it. Include screenshots in the PR description or as committed files so the project owner can review visual changes before merge.