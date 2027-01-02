import React, { Suspense, useEffect } from "react";
import { Switch, Route, Redirect, useLocation } from "wouter";
import { queryClient } from "./lib/queryClient";
import { QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Button } from "@/components/ui/button";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { RouteWrapper } from "./components/RouteWrapper";
import { AuthProvider } from "./lib/auth";
import { AthleteOrgProvider } from "./lib/athlete-org-context";
import Layout from "./components/layout";
import Login from "./pages/login";
import NotFound from "@/pages/not-found";
import { performanceMonitor } from "./utils/performance-monitoring";
import { CommandPaletteProvider, useCommandPalette } from "./components/command-palette/command-palette-provider";
import { CommandPalette } from "./components/command-palette/command-palette";
import { AddNoteDialogProvider } from "./components/athlete/add-note-dialog-provider";
import { KeyboardShortcutsHelp } from "./components/command-palette/keyboard-shortcuts-help";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { PWAInstallPrompt } from "./components/pwa-install-prompt";
import { OnboardingProvider, OnboardingTour } from "./components/onboarding";

// Register all Chart.js components once at app level
import "./lib/chart-setup";

// Lazy load heavy pages to reduce initial bundle size
const Dashboard = React.lazy(() => import("./pages/dashboard"));
const Teams = React.lazy(() => import("./pages/teams"));
const Athletes = React.lazy(() => import("./pages/athletes"));
const AthleteProfile = React.lazy(() => import("./pages/athlete-profile"));

// Athlete self-view pages (Profile/Dashboard split)
const MyProfile = React.lazy(() => import("./pages/my-profile"));
const MyDashboard = React.lazy(() => import("./pages/my-dashboard"));
const MyGoals = React.lazy(() => import("./pages/my-goals"));
const MyMeasurements = React.lazy(() => import("./pages/my-measurements"));
const MyMeasurementsAdd = React.lazy(() => import("./pages/my-measurements-add"));
const MyPeerComparison = React.lazy(() => import("./pages/my-peer-comparison"));
const MyGlobalProfile = React.lazy(() => import("./pages/my-global-profile"));
const UnifiedDashboard = React.lazy(() => import("./pages/unified-dashboard"));
const DataEntry = React.lazy(() => import("./pages/data-entry"));
const Publish = React.lazy(() => import("./pages/publish"));
const ImportExport = React.lazy(() => import("./pages/import-export"));
const AdminPage = React.lazy(() => import("./pages/admin"));
const AdminMeasurementsPage = React.lazy(() => import("./pages/admin-measurements"));
const AdminWellnessTemplates = React.lazy(() => import("./pages/admin-wellness-templates"));
const MetricsManagement = React.lazy(() => import("./pages/metrics-management"));
const SportsManagement = React.lazy(() => import("./pages/sports-management"));
const Organizations = React.lazy(() => import("./pages/organizations"));
const UserManagement = React.lazy(() => import("./pages/user-management"));
const Profile = React.lazy(() => import("./pages/profile"));
const UserProfile = React.lazy(() => import("./pages/user-profile"));
const OrganizationProfile = React.lazy(() => import("./pages/organization-profile"));
const OrganizationSettings = React.lazy(() => import("./pages/organization-settings"));
const OrgAdminSettings = React.lazy(() => import("./pages/org-admin-settings"));
const AcceptInvitation = React.lazy(() => import("./pages/accept-invitation"));
const Register = React.lazy(() => import("./pages/register"));
const CompleteProfile = React.lazy(() => import("./pages/complete-profile"));
const EnhancedLogin = React.lazy(() => import("./pages/enhanced-login"));
const ForgotPassword = React.lazy(() => import("./pages/forgot-password"));
const ResetPassword = React.lazy(() => import("./pages/reset-password"));
const VerifyEmail = React.lazy(() => import("./pages/verify-email"));
const PrivacyPolicy = React.lazy(() => import("./pages/privacy-policy"));
const TermsOfService = React.lazy(() => import("./pages/terms-of-service"));
const ParentalConsentWaiting = React.lazy(() => import("./pages/parental-consent"));
const ConsentConfirmation = React.lazy(() => import("./pages/consent-confirmation"));
const CoppaCollectParentEmail = React.lazy(() => import("./pages/coppa-collect-parent-email"));
const ParentDashboard = React.lazy(() => import("./pages/parent-dashboard"));
const ParentChildDetail = React.lazy(() => import("./pages/parent-child-detail"));
const ParentLinkChild = React.lazy(() => import("./pages/parent-link-child"));

// Lazy load sprint F-V pages
const CompareRuns = React.lazy(() => import("./pages/compare-runs"));
const SprintFv = React.lazy(() => import("./pages/sprint-fv"));
const SprintFvProfileDetail = React.lazy(() => import("./pages/sprint-fv-profile-detail"));

// Lazy load analytics pages to reduce initial bundle size
const Analytics = React.lazy(() => import("./pages/analytics"));
const CoachAnalytics = React.lazy(() => import("./pages/CoachAnalytics"));
const AthleteAnalytics = React.lazy(() => import("./pages/AthleteAnalytics"));

// Lazy load welcome page
const Welcome = React.lazy(() => import("./pages/welcome"));

// Lazy load wellness pages
const WellnessTemplates = React.lazy(() => import("./pages/wellness-templates"));
const WellnessSubmit = React.lazy(() => import("./pages/wellness-submit"));
const WellnessMyRequests = React.lazy(() => import("./pages/wellness-my-requests"));
const WellnessHistory = React.lazy(() => import("./pages/wellness-history"));
const WellnessAnalytics = React.lazy(() => import("./pages/wellness-analytics"));

// Lazy load benchmark pages
const Benchmarks = React.lazy(() => import("./pages/benchmarks"));
const OrganizationBenchmarks = React.lazy(() => import("./pages/organization-benchmarks"));
const CustomBenchmarks = React.lazy(() => import("./pages/custom-benchmarks"));
const AthleteBenchmarks = React.lazy(() => import("./pages/athlete-benchmarks"));
const BenchmarkSets = React.lazy(() => import("./pages/benchmark-sets"));
const BenchmarkSetDetail = React.lazy(() => import("./pages/benchmark-set-detail"));
const SiteBenchmarkSetDetail = React.lazy(() => import("./pages/site-benchmark-set-detail"));

// Lazy load custom metrics page
const CustomMetrics = React.lazy(() => import("./pages/custom-metrics"));

// Lazy load org metrics page (unified metrics configuration for org admins)
const OrgMetrics = React.lazy(() => import("./pages/org-metrics"));

// Lazy load report pages
const Reports = React.lazy(() => import("./pages/reports"));
const ReportTemplates = React.lazy(() => import("./pages/report-templates"));
const ReportTemplateEdit = React.lazy(() => import("./pages/report-template-edit"));
const ReportView = React.lazy(() => import("./pages/report-view"));
const ReportEdit = React.lazy(() => import("./pages/report-edit"));
const MultiReportView = React.lazy(() => import("./pages/multi-report-view"));
const CancelBooking = React.lazy(() => import("./pages/cancel-booking"));
const PublicSchedule = React.lazy(() => import("./pages/public-schedule"));
const RequestEvaluation = React.lazy(() => import("./pages/request-evaluation"));
const AcceptEvaluation = React.lazy(() => import("./pages/accept-evaluation"));
const ConfirmRequest = React.lazy(() => import("./pages/confirm-request"));
const PublicReport = React.lazy(() => import("./pages/public-report"));
const MyReports = React.lazy(() => import("./pages/my-reports"));
const MyReportView = React.lazy(() => import("./pages/my-report-view"));

// Lazy load component test pages (development only)
const TeamAthleteSelectorTest = React.lazy(() => import("./pages/component-test-team-selector"));

// Lazy load global athletes admin pages
const GlobalAthletes = React.lazy(() => import("./pages/global-athletes"));
const GlobalAthleteDetail = React.lazy(() => import("./pages/global-athlete-detail"));

// Lazy load membership request pages
const JoinOrganization = React.lazy(() => import("./pages/join-organization"));
const JoinByCode = React.lazy(() => import("./pages/join-by-code"));
const MyRequests = React.lazy(() => import("./pages/my-requests"));

// Lazy load notification settings page
const PendingAiEntries = React.lazy(() => import("./pages/pending-ai-entries"));
const NotificationSettings = React.lazy(() => import("./pages/notification-settings"));

// Lazy load event pages
const Events = React.lazy(() => import("./pages/events"));
const EvalTemplates = React.lazy(() => import("./pages/eval-templates"));
const EvalTemplateEdit = React.lazy(() => import("./pages/eval-template-edit"));
const MyEvents = React.lazy(() => import("./pages/my-events"));
const MySessions = React.lazy(() => import("./pages/my-sessions"));
const MySessionsSchedule = React.lazy(() => import("./pages/my-sessions-schedule"));
const MySession = React.lazy(() => import("./pages/my-session"));
const Sessions = React.lazy(() => import("./pages/sessions"));
const SessionRoster = React.lazy(() => import("./pages/session-roster"));
const SessionRequests = React.lazy(() => import("./pages/session-requests"));
const Programs = React.lazy(() => import("./pages/programs"));
const ProgramDetail = React.lazy(() => import("./pages/program-detail"));
const ProgramEdit = React.lazy(() => import("./pages/program-edit"));
const SessionEdit = React.lazy(() => import("./pages/session-edit"));
const EventNew = React.lazy(() => import("./pages/event-new"));
const EventEdit = React.lazy(() => import("./pages/event-edit"));
const EventDetail = React.lazy(() => import("./pages/event-detail"));
const EventJoin = React.lazy(() => import("./pages/event-join"));
const EventInvite = React.lazy(() => import("./pages/event-invite"));
const EventDataEntry = React.lazy(() => import("./pages/event-data-entry"));
const EventResults = React.lazy(() => import("./pages/event-results"));


function Router() {
  return (
    <Switch>
      <Route path="/accept-invitation">
        <Suspense fallback={<LoadingSpinner text="Loading..." />}>
          <AcceptInvitation />
        </Suspense>
      </Route>
      <Route path="/register">
        <Suspense fallback={<LoadingSpinner text="Loading..." />}>
          <Register />
        </Suspense>
      </Route>
      <Route path="/complete-profile">
        <Suspense fallback={<LoadingSpinner text="Loading..." />}>
          <CompleteProfile />
        </Suspense>
      </Route>
      <Route path="/login" component={Login} />
      <Route path="/enhanced-login">
        <Suspense fallback={<LoadingSpinner text="Loading..." />}>
          <EnhancedLogin />
        </Suspense>
      </Route>
      <Route path="/forgot-password">
        <Suspense fallback={<LoadingSpinner text="Loading..." />}>
          <ForgotPassword />
        </Suspense>
      </Route>
      <Route path="/reset-password">
        <Suspense fallback={<LoadingSpinner text="Loading..." />}>
          <ResetPassword />
        </Suspense>
      </Route>
      <Route path="/verify-email">
        <Suspense fallback={<LoadingSpinner text="Loading..." />}>
          <VerifyEmail />
        </Suspense>
      </Route>
      <Route path="/privacy">
        <Suspense fallback={<LoadingSpinner text="Loading..." />}>
          <PrivacyPolicy />
        </Suspense>
      </Route>
      <Route path="/terms">
        <Suspense fallback={<LoadingSpinner text="Loading..." />}>
          <TermsOfService />
        </Suspense>
      </Route>
      <Route path="/parental-consent">
        <Suspense fallback={<LoadingSpinner text="Loading..." />}>
          <ParentalConsentWaiting />
        </Suspense>
      </Route>
      <Route path="/consent/:token">
        <Suspense fallback={<LoadingSpinner text="Loading..." />}>
          <ConsentConfirmation />
        </Suspense>
      </Route>
      <Route path="/coppa/collect-parent-email">
        <Suspense fallback={<LoadingSpinner text="Loading..." />}>
          <CoppaCollectParentEmail />
        </Suspense>
      </Route>
      <Route path="/parent/children/:athleteId">
        <RouteWrapper loadingText="Loading Athlete...">
          <ParentChildDetail />
        </RouteWrapper>
      </Route>
      <Route path="/parent/link-child">
        <Suspense fallback={<LoadingSpinner text="Loading..." />}>
          <ParentLinkChild />
        </Suspense>
      </Route>
      <Route path="/parent-dashboard">
        <RouteWrapper loadingText="Loading Dashboard...">
          <ParentDashboard />
        </RouteWrapper>
      </Route>
      <Route path="/join/:code">
        <Suspense fallback={<LoadingSpinner text="Loading..." />}>
          <JoinByCode />
        </Suspense>
      </Route>
      <Route path="/join">
        <Suspense fallback={<LoadingSpinner text="Loading..." />}>
          <JoinOrganization />
        </Suspense>
      </Route>
      <Route path="/my-requests">
        <RouteWrapper loadingText="Loading Requests...">
          <MyRequests />
        </RouteWrapper>
      </Route>
      {["/cancel-booking", "/session-reply"].map((path) => (
        <Route key={path} path={path}>
          <Suspense fallback={<LoadingSpinner text="Loading..." />}>
            <CancelBooking />
          </Suspense>
        </Route>
      ))}
      <Route path="/schedule/:slug">
        <Suspense fallback={<LoadingSpinner text="Loading..." />}>
          <PublicSchedule />
        </Suspense>
      </Route>
      <Route path="/schedule/:slug/request/:sessionId">
        <Suspense fallback={<LoadingSpinner text="Loading..." />}>
          <RequestEvaluation />
        </Suspense>
      </Route>
      <Route path="/accept-evaluation">
        <Suspense fallback={<LoadingSpinner text="Loading..." />}>
          <AcceptEvaluation />
        </Suspense>
      </Route>
      <Route path="/confirm-request">
        <Suspense fallback={<LoadingSpinner text="Loading..." />}>
          <ConfirmRequest />
        </Suspense>
      </Route>
      <Route path="/public/reports/:token">
        <Suspense fallback={<LoadingSpinner text="Loading..." />}>
          <PublicReport />
        </Suspense>
      </Route>
      <Route path="/wellness/submit/:token">
        <Suspense fallback={<LoadingSpinner text="Loading..." />}>
          <WellnessSubmit />
        </Suspense>
      </Route>
      {/* Athlete self-view routes (Profile/Dashboard split) */}
      <Route path="/my-profile">
        <RouteWrapper loadingText="Loading Profile...">
          <MyProfile />
        </RouteWrapper>
      </Route>
      <Route path="/my-dashboard">
        <RouteWrapper loadingText="Loading Dashboard...">
          <MyDashboard />
        </RouteWrapper>
      </Route>
      <Route path="/my-goals">
        <RouteWrapper loadingText="Loading Goals...">
          <MyGoals />
        </RouteWrapper>
      </Route>
      <Route path="/my-measurements/add">
        <RouteWrapper loadingText="Loading Add Measurement...">
          <MyMeasurementsAdd />
        </RouteWrapper>
      </Route>
      <Route path="/my-measurements">
        <RouteWrapper loadingText="Loading Measurements...">
          <MyMeasurements />
        </RouteWrapper>
      </Route>
      <Route path="/my-reports/:shareId">
        <RouteWrapper loadingText="Loading Report...">
          <MyReportView />
        </RouteWrapper>
      </Route>
      <Route path="/my-reports">
        <RouteWrapper loadingText="Loading Reports...">
          <MyReports />
        </RouteWrapper>
      </Route>
      <Route path="/my-peer-comparison">
        <RouteWrapper loadingText="Loading Peer Comparison...">
          <MyPeerComparison />
        </RouteWrapper>
      </Route>
      <Route path="/my-global-profile">
        <RouteWrapper loadingText="Loading Global Profile...">
          <MyGlobalProfile />
        </RouteWrapper>
      </Route>
      <Route path="/pending-ai-entries">
        <RouteWrapper loadingText="Loading Pending AI Entries...">
          <PendingAiEntries />
        </RouteWrapper>
      </Route>
      <Route path="/notification-settings">
        <RouteWrapper loadingText="Loading Settings...">
          <NotificationSettings />
        </RouteWrapper>
      </Route>
      <Route path="/unified-dashboard">
        <RouteWrapper loadingText="Loading Unified Dashboard...">
          <UnifiedDashboard />
        </RouteWrapper>
      </Route>

      {/* Coach view of athlete - more specific routes first */}
      <Route path="/athletes/:id/profile">
        <RouteWrapper loadingText="Loading Athlete Profile...">
          <AthleteProfile />
        </RouteWrapper>
      </Route>
      <Route path="/athletes/:id/dashboard">
        <RouteWrapper loadingText="Loading Athlete Dashboard...">
          <AthleteProfile />
        </RouteWrapper>
      </Route>

      {/* Legacy athlete route - redirects to dashboard view */}
      <Route path="/athletes/:id">
        <RouteWrapper>
          <AthleteProfile />
        </RouteWrapper>
      </Route>
      <Route path="/athletes">
        <RouteWrapper loadingText="Loading Athletes...">
          <Athletes />
        </RouteWrapper>
      </Route>
      <Route path="/organizations/:id/settings/admin">
        <RouteWrapper loadingText="Loading Organization Settings...">
          <OrgAdminSettings />
        </RouteWrapper>
      </Route>
      <Route path="/organizations/:id/settings">
        <RouteWrapper loadingText="Loading Organization Settings...">
          <OrganizationSettings />
        </RouteWrapper>
      </Route>
      <Route path="/organizations/:id">
        <RouteWrapper>
          <OrganizationProfile />
        </RouteWrapper>
      </Route>
      <Route path="/organizations">
        <RouteWrapper loadingText="Loading Organizations...">
          <Organizations />
        </RouteWrapper>
      </Route>
      <Route path="/users/:id">
        <RouteWrapper loadingText="Loading User...">
          <UserProfile />
        </RouteWrapper>
      </Route>
      <Route path="/user-management">
        <RouteWrapper loadingText="Loading User Management...">
          <UserManagement />
        </RouteWrapper>
      </Route>
      <Route path="/global-athletes/:id">
        <RouteWrapper loadingText="Loading Global Athlete...">
          <GlobalAthleteDetail />
        </RouteWrapper>
      </Route>
      <Route path="/global-athletes">
        <RouteWrapper loadingText="Loading Global Athletes...">
          <GlobalAthletes />
        </RouteWrapper>
      </Route>
      <Route path="/data-entry">
        <RouteWrapper loadingText="Loading Data Entry...">
          <DataEntry />
        </RouteWrapper>
      </Route>
      <Route path="/analytics">
        <RouteWrapper loadingText="Loading Analytics...">
          <Analytics />
        </RouteWrapper>
      </Route>
      <Route path="/coach-analytics">
        <RouteWrapper loadingText="Loading Coach Analytics...">
          <CoachAnalytics />
        </RouteWrapper>
      </Route>
      <Route path="/athlete-analytics">
        <RouteWrapper loadingText="Loading Athlete Analytics...">
          <AthleteAnalytics />
        </RouteWrapper>
      </Route>
      <Route path="/compare-runs">
        <RouteWrapper loadingText="Loading Compare Runs...">
          <CompareRuns />
        </RouteWrapper>
      </Route>
      <Route path="/sprint-fv/:id">
        <RouteWrapper loadingText="Loading Sprint F-V Profile...">
          <SprintFvProfileDetail />
        </RouteWrapper>
      </Route>
      <Route path="/sprint-fv">
        <RouteWrapper loadingText="Loading Sprint F-V...">
          <SprintFv />
        </RouteWrapper>
      </Route>
      <Route path="/publish">
        <RouteWrapper loadingText="Loading Publish...">
          <Publish />
        </RouteWrapper>
      </Route>
      <Route path="/import-export">
        <RouteWrapper loadingText="Loading Import/Export...">
          <ImportExport />
        </RouteWrapper>
      </Route>
      {/* More specific /admin/* routes must come before /admin */}
      <Route path="/admin/measurements">
        <RouteWrapper loadingText="Loading Measurements...">
          <AdminMeasurementsPage />
        </RouteWrapper>
      </Route>
      <Route path="/wellness-templates">
        <RouteWrapper loadingText="Loading Wellness Templates...">
          <AdminWellnessTemplates />
        </RouteWrapper>
      </Route>
      <Route path="/admin">
        <RouteWrapper loadingText="Loading Admin...">
          <AdminPage />
        </RouteWrapper>
      </Route>
      <Route path="/metrics">
        <RouteWrapper loadingText="Loading Metrics Management...">
          <MetricsManagement />
        </RouteWrapper>
      </Route>
      <Route path="/sports">
        <RouteWrapper loadingText="Loading Sports Management...">
          <SportsManagement />
        </RouteWrapper>
      </Route>
      <Route path="/benchmarks">
        <RouteWrapper loadingText="Loading Benchmarks...">
          <Benchmarks />
        </RouteWrapper>
      </Route>
      <Route path="/benchmark-sets/:setId">
        <RouteWrapper loadingText="Loading Benchmark Set...">
          <SiteBenchmarkSetDetail />
        </RouteWrapper>
      </Route>
      <Route path="/organizations/:id/custom-benchmarks">
        <RouteWrapper loadingText="Loading Custom Benchmarks...">
          <CustomBenchmarks />
        </RouteWrapper>
      </Route>
      <Route path="/organizations/:id/metrics">
        <RouteWrapper loadingText="Loading Metrics Configuration...">
          <OrgMetrics />
        </RouteWrapper>
      </Route>
      {/* Legacy route - redirects to new unified metrics page */}
      <Route path="/organizations/:id/custom-metrics">
        <RouteWrapper loadingText="Loading Custom Metrics...">
          <CustomMetrics />
        </RouteWrapper>
      </Route>
      <Route path="/organizations/:id/benchmarks">
        <RouteWrapper loadingText="Loading Organization Benchmarks...">
          <OrganizationBenchmarks />
        </RouteWrapper>
      </Route>
      {/* Benchmark set detail must come before list (more specific route first) */}
      <Route path="/organizations/:id/benchmark-sets/:setId">
        <RouteWrapper loadingText="Loading Benchmark Set...">
          <BenchmarkSetDetail />
        </RouteWrapper>
      </Route>
      <Route path="/organizations/:id/benchmark-sets">
        <RouteWrapper loadingText="Loading Benchmark Sets...">
          <BenchmarkSets />
        </RouteWrapper>
      </Route>
      <Route path="/athletes/:id/benchmarks">
        <RouteWrapper loadingText="Loading Athlete Benchmarks...">
          <AthleteBenchmarks />
        </RouteWrapper>
      </Route>
      <Route path="/teams">
        <RouteWrapper loadingText="Loading Teams...">
          <Teams />
        </RouteWrapper>
      </Route>
      <Route path="/wellness-analytics">
        <RouteWrapper loadingText="Loading Wellness Analytics...">
          <WellnessAnalytics />
        </RouteWrapper>
      </Route>
      <Route path="/wellness">
        <RouteWrapper loadingText="Loading Wellness...">
          <WellnessTemplates />
        </RouteWrapper>
      </Route>
      <Route path="/wellness/my-requests">
        <RouteWrapper loadingText="Loading Requests...">
          <WellnessMyRequests />
        </RouteWrapper>
      </Route>
      {/* Older push notifications linked here */}
      <Route path="/wellness-my-requests">
        <Redirect to="/wellness/my-requests" />
      </Route>
      <Route path="/wellness/history">
        <RouteWrapper loadingText="Loading History...">
          <WellnessHistory />
        </RouteWrapper>
      </Route>
      <Route path="/profile">
        <RouteWrapper loadingText="Loading Profile...">
          <Profile />
        </RouteWrapper>
      </Route>
      <Route path="/reports/multi">
        <RouteWrapper loadingText="Loading Reports...">
          <MultiReportView />
        </RouteWrapper>
      </Route>
      {/* Report templates: before /reports/:id, which would otherwise match "templates" as a report id */}
      <Route path="/reports/templates/:templateId">
        <RouteWrapper loadingText="Loading Template...">
          <ReportTemplateEdit />
        </RouteWrapper>
      </Route>
      <Route path="/reports/templates">
        <RouteWrapper loadingText="Loading Templates...">
          <ReportTemplates />
        </RouteWrapper>
      </Route>
      <Route path="/reports/:id/edit">
        <RouteWrapper loadingText="Loading Report...">
          <ReportEdit />
        </RouteWrapper>
      </Route>
      <Route path="/reports/:id">
        <RouteWrapper loadingText="Loading Report...">
          <ReportView />
        </RouteWrapper>
      </Route>
      <Route path="/reports">
        <RouteWrapper loadingText="Loading Reports...">
          <Reports />
        </RouteWrapper>
      </Route>
      {/* Legacy device import URL - redirect to data entry tab */}
      <Route path="/import/device">
        <Redirect to="/data-entry?tab=device" />
      </Route>
      {/* Event routes - specific routes must come before generic */}
      {/* Without a code too: My Events links here, and /events/:eventId would otherwise take "join" for an id */}
      <Route path="/events/join/:code?">
        <RouteWrapper loadingText="Loading Event...">
          <EventJoin />
        </RouteWrapper>
      </Route>
      <Route path="/events/invite/:token">
        <RouteWrapper loadingText="Loading Invitation...">
          <EventInvite />
        </RouteWrapper>
      </Route>
      <Route path="/events/new">
        <RouteWrapper loadingText="Loading Event Form...">
          <EventNew />
        </RouteWrapper>
      </Route>
      {/* Eval templates: before /events/:eventId, which would otherwise match "templates" as an event id */}
      <Route path="/events/templates/:templateId">
        <RouteWrapper loadingText="Loading Template...">
          <EvalTemplateEdit />
        </RouteWrapper>
      </Route>
      <Route path="/events/templates">
        <RouteWrapper loadingText="Loading Templates...">
          <EvalTemplates />
        </RouteWrapper>
      </Route>
      <Route path="/events/:eventId/data-entry">
        <RouteWrapper loadingText="Loading Data Entry...">
          <EventDataEntry />
        </RouteWrapper>
      </Route>
      <Route path="/events/:eventId/results">
        <RouteWrapper loadingText="Loading Results...">
          <EventResults />
        </RouteWrapper>
      </Route>
      <Route path="/events/:eventId/edit">
        <RouteWrapper loadingText="Loading Event Editor...">
          <EventEdit />
        </RouteWrapper>
      </Route>
      <Route path="/events/:eventId">
        <RouteWrapper loadingText="Loading Event...">
          <EventDetail />
        </RouteWrapper>
      </Route>
      <Route path="/events">
        <RouteWrapper loadingText="Loading Events...">
          <Events />
        </RouteWrapper>
      </Route>
      <Route path="/my-events">
        <RouteWrapper loadingText="Loading My Events...">
          <MyEvents />
        </RouteWrapper>
      </Route>
      {/* The family's sessions (AM-FEAT-038) */}
      <Route path="/my-sessions/schedule">
        <RouteWrapper loadingText="Loading Sessions...">
          <MySessionsSchedule />
        </RouteWrapper>
      </Route>
      <Route path="/my-sessions/:id">
        <RouteWrapper loadingText="Loading Session...">
          <MySession />
        </RouteWrapper>
      </Route>
      <Route path="/my-sessions">
        <RouteWrapper loadingText="Loading Sessions...">
          <MySessions />
        </RouteWrapper>
      </Route>

      {/* Coach sessions (AM-FEAT-038) */}
      <Route path="/sessions/new">
        <RouteWrapper loadingText="Loading Session...">
          <SessionEdit />
        </RouteWrapper>
      </Route>
      <Route path="/sessions/:id/edit">
        <RouteWrapper loadingText="Loading Session...">
          <SessionEdit />
        </RouteWrapper>
      </Route>
      <Route path="/sessions/requests">
        <RouteWrapper loadingText="Loading Requests...">
          <SessionRequests />
        </RouteWrapper>
      </Route>
      <Route path="/sessions/:id">
        <RouteWrapper loadingText="Loading Roster...">
          <SessionRoster />
        </RouteWrapper>
      </Route>
      <Route path="/sessions">
        <RouteWrapper loadingText="Loading Sessions...">
          <Sessions />
        </RouteWrapper>
      </Route>
      <Route path="/programs/new">
        <RouteWrapper loadingText="Loading Program...">
          <ProgramEdit />
        </RouteWrapper>
      </Route>
      <Route path="/programs/:id/edit">
        <RouteWrapper loadingText="Loading Program...">
          <ProgramEdit />
        </RouteWrapper>
      </Route>
      <Route path="/programs/:id">
        <RouteWrapper loadingText="Loading Program...">
          <ProgramDetail />
        </RouteWrapper>
      </Route>
      <Route path="/programs">
        <RouteWrapper loadingText="Loading Programs...">
          <Programs />
        </RouteWrapper>
      </Route>
      {/* Component test pages (development) */}
      <Route path="/component-test/team-selector">
        <RouteWrapper loadingText="Loading Component Test...">
          <TeamAthleteSelectorTest />
        </RouteWrapper>
      </Route>
      {/* Welcome page (/) must come after /dashboard to avoid route conflicts
          The Welcome component handles authenticated user redirect to /dashboard internally */}
      <Route path="/dashboard">
        <RouteWrapper loadingText="Loading Dashboard...">
          <Dashboard />
        </RouteWrapper>
      </Route>
      <Route path="/">
        <RouteWrapper loadingText="Loading...">
          <Welcome />
        </RouteWrapper>
      </Route>
      {/* 404 Not Found - must be last (catch-all route) */}
      <Route component={NotFound} />
    </Switch>
  );
}

function AppContent() {
  const { isHelpOpen, closeHelp } = useCommandPalette();
  const [location] = useLocation();

  return (
    <Layout>
      <Toaster />
      <ErrorBoundary fallback={<div className="p-4 text-sm text-muted-foreground">Command palette unavailable</div>}>
        <CommandPalette />
      </ErrorBoundary>
      <KeyboardShortcutsHelp isOpen={isHelpOpen} onClose={closeHelp} />
      <PWAInstallPrompt />
      <OnboardingTour />
      {/* Without this a render error on any route unmounts the whole tree and leaves a blank screen */}
      <ErrorBoundary
        resetKey={location}
        fallback={
          <div className="container mx-auto py-8" role="alert">
            <p className="font-medium">Something went wrong loading this page.</p>
            <p className="text-sm text-muted-foreground mt-1">Try reloading, or use the menu to go somewhere else.</p>
            <Button variant="outline" className="mt-4" onClick={() => window.location.reload()}>Reload</Button>
          </div>
        }
      >
        <Router />
      </ErrorBoundary>
    </Layout>
  );
}

function App() {
  useEffect(() => {
    // Initialize chunk loading monitoring in development
    if (process.env.NODE_ENV === 'development') {
      performanceMonitor.monitorChunkLoading();
    }
  }, []);

  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <AuthProvider>
          <AthleteOrgProvider>
            <OnboardingProvider>
              <CommandPaletteProvider>
                <AddNoteDialogProvider>
                  <AppContent />
                </AddNoteDialogProvider>
              </CommandPaletteProvider>
            </OnboardingProvider>
          </AthleteOrgProvider>
        </AuthProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;