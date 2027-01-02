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
- `npm run db:migrate` - Run drizzle migrations (`drizzle/migrations/`)
- `npm run db:migrate:manual` - Run manual SQL migrations in `migrations/`, 0014 and above (see `docs/MIGRATION_SYSTEM_REMEDIATION.md`)
- `npm run db:migrate:all` - Run all migrations (drizzle + manual)
- `npm run db:validate` - Validate migration safety before applying

#### Migration System Architecture

This project uses a **dual migration system**:

1. **Drizzle migrations** (`drizzle/migrations/`, 0000-0006): applied via `npm run db:migrate`
   - Uses drizzle-orm's migrate() function, tracked in `drizzle.__drizzle_migrations`
   - On a database made with `db:push` the runner only marks them as applied
   - They do not replay on an empty database; build a new one with `db:push`

2. **Manual SQL migrations** (`migrations/`, 0014 and above): applied via `npm run db:migrate:manual`
   - Pure SQL, tracked in the `manual_migrations` table, `*_down.sql` files are never applied

**`migrations/0000-0013` are run by neither runner.** They are history. 0213 added the indexes from them that were
still missing; a new index or constraint belongs in a new `migrations/` file, never in one of these.

**For new migrations**: add an idempotent `migrations/NNNN_name.sql` (next free number, with a `_down.sql`), and declare
the same change in `packages/shared/schema/` because CI builds its database with `db:push`. See
`docs/MIGRATION_SYSTEM_REMEDIATION.md` for reserved numbers and history.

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
its transaction. Bulk delete is deliberately scoped to the primary organization, with the role and the scope taken from
that same organization.

**An organization must be selected to enter a result for someone else.** Single, run, batch, CSV and photo entry send
`organizationId` (`requireWriterOrganization`, `measurement-create-auth.ts`): writer role there, the organization active,
the athlete a member or on one of its teams, a picked team inside it. A request without it uses the writer's only writer
organization (site admins must send it). A team is not required, and `createMeasurement` refuses a row for another person
that has no organization. Entering your own result needs an athlete membership, or no membership at all, and it stays
personal unless it names a team. The web screens share one choice (`useEntryOrganization`, `EntryOrganizationSelect`).
Direct service callers pass `authorizedOrganizationId`, used only when the athlete belongs to it now (not checked against
the measurement date). Older rows: `scripts/backfill-measurement-organization.ts` (dry run by default, `--apply` writes).
`MeasurementService.createMeasurement` is the only writer of entered measurements (there is no storage writer). CSV and photo
rows pass `imported: true` (what differs is documented on `MeasurementWriteOptions`) with `suppressSideEffects: true`.
Tests: `tests/integration/import-stored-rows.test.ts`.

**A result can have no team** (athlete on several teams, older device imports). Team statistics and the report team
filter use `countsForTeams` (`packages/api/utils/current-roster.ts`): a row with a team counts for that team only; a
verified row without one counts for the athlete's current teams in that organization.

**Organization analytics count only the organization's own rows:** use `verifiedInOrg(orgId)`
(`packages/api/utils/measurement-scope.ts`) for dashboard, leaderboard, trends, most-improved, at-risk, team stats, chart
and benchmark analytics, never the athlete's memberships or teams; a row without an organization is in no organization view.
One athlete's benchmark status (also in MCP) counts that organization's rows, and one athlete's stats count the
organizations where the caller is coach / org admin of the athlete (site admin: all). An athlete's view of their own data
stays cross-organization (own stats, own benchmark status, and an individual analysis of themself in
`POST /api/analytics/dashboard`). Tests: `tests/integration/org-scoped-analytics.test.ts`.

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
**Rule: team and individual report reads (`GET /api/reports/:id`, generate, PDF) go through `resolveReportAccess` (`packages/api/routes/report-write-access.ts`). A writer (coach / org admin / site admin) of the report row's own organization has full access. A non-writer gets access only through a share to them, a share to their linked child, or as the creator of an individual report about themself, and only while that athlete is still a member of the report's organization; an individual report is then pinned to that athlete whatever `athleteId` is sent. Everyone else gets 404. For an individual report, a writer naming an athlete outside the report's organization gets 400, except the report's own configured athlete who has since left (team reports ignore `athleteId`). Any new route that reads reports must use it (eval rows keep `canAccessEvalRow` first).** An individual report about an athlete can be shared only with that athlete. The `GET /api/reports` list, `/api/my/reports`, its unread count and the parent's child report list follow the same rules; a non-writer creator may change or delete only their own individual report about themself. Tests: `tests/integration/report-access.test.ts`.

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
- Web: `components/athlete/FormReviewsCard.tsx` (`mode="coach"` on the athlete profile, `mode="athlete"` read-only on `/my-dashboard`: reviews posted in the last 14 days with a "New" dot below the wellness strip, older ones below the test results, no empty card), `AddFormReviewDialog.tsx`, `lib/athlete-form-reviews-api.ts`, toggles in `components/notifications/notification-preferences-card.tsx`
- Tests: `tests/integration/athlete-form-reviews.test.ts`, `components/athlete/__tests__/FormReviewsCard.test.tsx`, `components/athlete/__tests__/AddFormReviewDialog.test.tsx`, `lib/__tests__/athlete-form-reviews-api.test.tsx`, `tests/e2e/form-reviews-crud.spec.ts` (run locally until the E2E suite is green, #490)

**Run media (AM-FEAT-035):** a review may link a **session** (`session_date`) plus an optional **device run** (`run_id` = `calculationMetadata.runId`, checked against a verified measurement of that athlete, organization and date; browser-built run keys are never stored), and may carry a **kinogram** image instead of or as well as the video (a review keeps at least one). `include_on_reports` (default false, per item) opts it into the individual report; `report-run-media.ts` reads only opted-in items (newest 12; summary and drill never sent) with the same read gate. **Public report links carry the video items only** (frozen at link creation, `hasImage: false`); never kinograms. Kinograms live in a **private bucket** (`form-reviews/<orgId>/<reviewId>.jpg`), re-encoded without metadata, served only by `GET /api/athlete-form-reviews/:id/image` (the athlete, or a writer of the row's organization; parents do not see them in the in-app report yet). **Rule: every delete path deletes the object too** (route, athlete, user, organization, COPPA deletion, profile merge clash; `npm run media:sweep-orphans` for leftovers). Key files: `services/media-storage.ts`, `services/report-run-media.ts`, `migrations/0194_add_form_review_image.sql` (provisional), web `utils/run-reviews.ts` (`placeReviews`), `components/athlete/{RunReviewActions,KinogramButton,useRunReviews}.tsx`, `components/reports/RunMediaReportCard.tsx`; tests `tests/integration/form-review-images.test.ts`, `report-run-media.test.ts`. Spec: `bta-business/specs/AM-FEAT-035_run-media.md`.

**Docs:** `docs/FORM_REVIEWS.md`.

### Result Notes (AM-FEAT-033)
A status chip (Ahead / Near average / Behind) and one status sentence on each result row of eval reports and individual reports. Spec: `bta-business/specs/AM-FEAT-033_result-notes.md`.

**Rules:** bands come only from `packages/api/services/result-note.ts` (pure; template notes, no AI, no numbers). "Near" is within one typical error (`TYPICAL_ERROR`, provisional, only a few metric codes have one; others get no chip). Behind is neutral grey, never red. Wording follows the comparison: "age-group average" only for eval age-group matches, "benchmark" on individual reports (they include D1 sets and coach targets). Body measures, balance/asymmetry, MQI and codes without a vetted meaning never get a chip or an automatic note (`NO_NOTE_CODES`); on individual reports a coach may still write a note on them. The under-16 growth line is shown once per report by each renderer, never inside a note. Trends are shown only when the change beats the typical error and the tests are 28+ days apart.

**Storage and access:** eval notes are edited in the eval dialog and frozen into the saved model (`resultNotesOverride`, eval `config` stays immutable; eval reports have no AI, ADR-002). Individual notes are overrides in `reports.result_notes` (`{text, status, hidden?, editedBy, editedAt}`); an override whose stored `status` no longer matches the current band falls back to the automatic note and is flagged `stale`. A coach may write a note on **any metric with a result**: without a band the stored `status` is null and readers get it in the sparse `athlete.unratedNotes` (no chip), **never as a null band in `athlete.resultNotes`**. `resolveResultNotes` builds both maps for every reader. Every note passes the same wording check (body-weight words stay blocked). Stored notes apply only to the report's configured athlete, the raw `resultNotes` column is stripped for non-writers with `coachNotes`, and snapshots freeze only the automatic notes. The PATCH takes the `band` the coach saw (409 when it changed) and restamps `status` only when `text` is sent. `PATCH /api/reports/:id/result-notes` and `POST /api/reports/:id/result-notes/generate` (AI drafts, never saved by themselves): writer of the report row's own organization via `getOrgRole`, never `session.user.role`; everyone else 404; eval rows 400 after `canAccessEvalRow`. Public links merge saved notes live like insights. AI drafts need AI enabled and, for under-13 or unknown-DOB athletes, parental consent (fail closed); every drafted line passes `result-note-ai.ts` validation or the automatic note stays. COPPA: `result_notes` is in the data export; a deletion deletes the individual report with its notes.

**Key files:** `packages/api/services/result-note.ts`, `result-note-ai.ts`, `packages/shared/result-note-copy.ts`, `result-notes.ts`, `eval-report-config.ts` (`resultNotesOverride`), `migrations/0190_add_report_result_notes.sql` (number provisional), web `components/reports/ResultNote.tsx`, `ResultNoteEditor.tsx`, `ResultNoteDraftButton.tsx`, `components/events/EvalReportDialog.tsx`. Tests: `tests/integration/result-notes.test.ts`, `result-notes-generate.test.ts`, `eval-report-routes.test.ts`.

### Compare Runs (AM-FEAT-040)
Sprint and fly runs of several athletes side by side. Spec: `bta-business/specs/AM-FEAT-040_compare-runs.md`.

**Rule: coach / org admin of the organization in the path, or a site admin (`hasOrgRole`, never `session.user.role`); athletes and parents never see another athlete's runs. Rows are that organization's verified runs of its current athletes, without notes or file names.** Endpoints: `packages/api/routes/run-comparison-routes.ts`; tests: `tests/integration/run-comparison.test.ts`.

### MCP server (AM-FEAT-036)
`POST /mcp` (MCP Streamable HTTP, stateless) lets a coach's AI agent read data and push measurements, authenticated by personal API tokens (`Authorization: Bearer am_pat_...`, table `api_tokens`, only the SHA-256 hash stored). Off unless `MCP_ENABLED=true` (404 otherwise, read per request). Guide: `docs/MCP_SERVER.md`; spec `bta-business/specs/AM-FEAT-036_mcp-server.md`.

**Rules:** a token acts as its user and never as more: only organizations where `getOrgRole` says coach / org_admin AND the org admin switched `mcp_enabled` on (notice accepted, stored); never `session.user.role`; site-admin status gives nothing (the token user is built with `isSiteAdmin: false`). Athletes resolve through athlete memberships only. Org switches are respected (wellness needs `wellnessEnabled`, F-V needs `sprintFvEnabled`). Writes are plain measurements only, always unverified, `import_source = 'mcp'`, with no notification or achievements until a coach verifies them (`MeasurementService.bulkVerify` runs them then, one notice per athlete). Revoke every token of a user wherever a password is written (`revokeAllApiTokensForUser`). **Owner decisions that override earlier rules: no AI flag or parental-consent gate on MCP reads, and all coaching-note categories (injury, readiness) are readable.** Free text goes out in `untrusted*` fields.

**Key files:** `packages/api/mcp/{server,tools,access}.ts`, `services/api-token-service.ts`, `middleware/api-token-auth.ts`, `routes/api-token-routes.ts`, `services/measurement-create-auth.ts` (shared with `POST /api/measurements`), `services/athlete-note-service.ts`, `lib/api-token-revocation.ts`, `migrations/0196_add_api_tokens.sql` (number provisional; renumber at merge). Web: API tokens card, MCP switch in org-admin settings, `/pending-ai-entries`. Tests: `tests/integration/{api-tokens,mcp-server,measurement-bulk-verify-coach}.test.ts`, `tests/e2e/api-tokens-crud.spec.ts` (run locally until #490).

### Session Schedule (AM-FEAT-038)
Sessions that athletes sign up for, separate from Events: coach sessions, repeats, programs, roster and check-in, family booking, the public schedule page, session emails. Off per organization by default (`session_settings.sessions_enabled`).

**Rule: read `docs/SESSIONS.md` before you touch any session code (routes, services, emails, bookings, programs, the public page). It holds the access rules, lock order and privacy rules; they are binding like the rules in this file.** Every session route must use `requireSessionsEnabled((req) => organizationId)` with the organization of the ROW, plus its own role check. Emails: `docs/SESSION_EMAILS.md`. Spec: `bta-business/specs/AM-FEAT-038_session-schedule-signup.md`.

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
- `/api/enhanced-auth/login` has its own limiter of 5 requests per 15 minutes per IP and `/api/enhanced-auth/change-password` one of 20 (`packages/api/routes/enhanced-auth.ts`); neither is shared with the `/api/auth/*` buckets above. Logout, forgot-password and the reset-token endpoints exist only under `/api/auth/*`.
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