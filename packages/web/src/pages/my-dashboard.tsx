/**
 * My Dashboard Page
 *
 * Displays the athlete's dynamic performance data (verified results only):
 * - Welcome hero with streak tracking
 * - 4-week recap
 * - Last session in plain sentences
 * - Metric progress cards, most recently tested first; tests older than 180 days collapsed;
 *   each says where the best result stands (tier / peers at 14+, above or below average under 14)
 * - Goal tracking in main area
 * - Achievements, peer comparison (14+ only) and wellness status (compact row)
 *
 * This page is for athletes viewing their own performance data.
 * Static info (name, contact) is on /my-profile.
 */

import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '@/lib/auth';
import { useAthleteViewOrganization } from '@/lib/athlete-org-context';
import { useAthleteContext } from '@/hooks/useAthleteContext';
import { useAthleteDashboardData, type DashboardData } from '@/hooks/useAthleteDashboardData';
import { useAthleteProfile } from '@/hooks/useAthleteProfile';
import { useAthleteMetricStanding } from '@/hooks/useAthleteMetricStanding';
import { useAthleteWellnessStatus } from '@/hooks/useAthleteWellnessStatus';
import { useActiveGoals, GoalStatus, GoalType } from '@/hooks/useGoals';
import { useAvailableMetrics } from '@/hooks/use-available-metrics';
import { useAthleteMetricExplanations } from '@/hooks/useAthleteMetricExplanations';
import { AthleteHomeHero } from '@/components/athlete/AthleteHomeHero';
import { FormReviewsCard } from '@/components/athlete/FormReviewsCard';
import { LastSessionCard } from '@/components/athlete/LastSessionCard';
import { FourWeekRecapCard } from '@/components/athlete/FourWeekRecapCard';
import { WellnessStatusCard } from '@/components/athlete/WellnessStatusCard';
import { PendingTasksBanner } from '@/components/athlete/PendingTasksBanner';
import { MetricProgressCard } from '@/components/athlete/MetricProgressCard';
import { AthleteRunCards } from '@/components/athlete/AthleteRunCards';
import { MetricGroupGrid } from '@/components/athlete/MetricGroupGrid';
import { AchievementsCard } from '@/components/athlete/AchievementsCard';
import { ChooseOrganizationHint } from '@/components/athlete/ChooseOrganizationHint';
import { GoalProgressCard } from '@/components/athlete/GoalProgressCard';
import { PeerComparisonCard } from '@/components/athlete/PeerComparisonCard';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Loader2, AlertCircle, BarChart3, Target, ArrowRight, ChevronDown } from 'lucide-react';
import { orderMetricsByRecency } from '@/utils/athlete-dashboard-utils';
import { isUnderAgeOrUnknownDob } from '@shared/coppa-utils';
import { Redirect, Link } from 'wouter';
import type { Goal, SiteSettings, Organization } from '@shared/schema';

export default function MyDashboardPage() {
  const { user, isLoading: authLoading, organizationContext } = useAuth();
  const viewOrganization = useAthleteViewOrganization();
  const { athleteId, isLoading: contextLoading } = useAthleteContext();

  // Verified results only: every comparison, PR, trend and recap uses coach-verified data.
  // Self-entered results stay on /my-measurements.
  const { data: dashboardData, isLoading, isError, error } = useAthleteDashboardData(athleteId, {
    includeUnverified: false,
  });

  // Fetch athlete profile for hero component
  const { data: athlete } = useAthleteProfile(athleteId);

  // Under 14 or no birth date (also while the profile loads): youth wording on lower results
  const isYouth = isUnderAgeOrUnknownDob(athlete?.birthDate, 14);

  // Fetch active goals count for summary card
  const { data: activeGoals = [] } = useActiveGoals();

  // Fetch available metrics to get isDerived and dependentMetrics info
  const { metrics: availableMetrics, isLoading: metricsLoading } = useAvailableMetrics();

  // Fetch metric explanations for every metric the athlete has access to
  const availableMetricCodes = useMemo(
    () => dashboardData?.availableMetrics ?? [],
    [dashboardData?.availableMetrics],
  );
  const { explanations } = useAthleteMetricExplanations(availableMetricCodes);

  // Map of metric code → human label, so derived-metric cards can render
  // their dependency footer without falling back to the raw code.
  const metricLabelMap = useMemo(
    () => Object.fromEntries(availableMetrics.map((m) => [m.code, m.label])),
    [availableMetrics],
  );

  // Fetch site settings to check wellness module status (public endpoint for athletes)
  const { data: siteSettings } = useQuery<SiteSettings>({
    queryKey: ['/api/site-settings/public'],
    enabled: !!user?.id,
    staleTime: 5 * 60 * 1000, // Cache for 5 minutes
  });

  // Fetch organization to check org-level wellness status. Not the chosen one: wellness requests come from all organizations
  const { data: organization } = useQuery<Organization>({
    queryKey: [`/api/organizations/${organizationContext}`],
    enabled: !!organizationContext,
    staleTime: 5 * 60 * 1000, // Cache for 5 minutes
  });

  // Calculate wellness enabled status based on site and org settings
  const wellnessModuleEnabled = siteSettings?.wellnessModuleEnabled ?? true;
  const orgWellnessEnabled = organization?.wellnessEnabled ?? true;
  const isWellnessEnabled = wellnessModuleEnabled && orgWellnessEnabled;

  // Fetch athlete's wellness status for dashboard card
  const { data: wellnessData } = useAthleteWellnessStatus(isWellnessEnabled && !!user?.id);

  // Note: Measurements are already grouped by useAthleteDashboardData hook internally
  // This local grouping is kept for the MetricProgressCard component which expects grouped data
  const measurementsByMetric = useMemo(() => {
    if (!dashboardData?.measurements) return {} as Record<string, DashboardData['measurements']>;
    const grouped: Record<string, DashboardData['measurements']> = {};
    dashboardData.measurements.forEach((m) => {
      if (!grouped[m.metric]) {
        grouped[m.metric] = [];
      }
      grouped[m.metric].push(m);
    });
    return grouped;
  }, [dashboardData?.measurements]);

  const metricCategories = useMemo(
    () => Object.fromEntries(availableMetrics.map((m) => [m.code, m.category])),
    [availableMetrics],
  );

  // Most recently tested first; no test in 180 days goes under "Older tests"
  const metricOrder = useMemo(
    () => orderMetricsByRecency(dashboardData?.measurements ?? []),
    [dashboardData?.measurements],
  );
  const testedMetrics = useMemo(() => [...metricOrder.recent, ...metricOrder.older], [metricOrder]);

  // Where each best result stands: one batch request for every tested metric
  const { standings } = useAthleteMetricStanding({
    athleteId,
    userId: user?.id,
    metrics: testedMetrics,
    birthDate: athlete?.birthDate,
  });

  // Redirect if not logged in
  if (!authLoading && !user) {
    return <Redirect to="/login" />;
  }

  // Redirect if not an athlete
  if (!authLoading && user && !user.athleteId) {
    return <Redirect to="/dashboard" />;
  }

  // Loading state
  if (authLoading || contextLoading || isLoading) {
    return (
      <div className="flex items-center justify-center min-h-[400px]">
        <div className="text-center">
          <Loader2 className="h-8 w-8 animate-spin text-blue-500 mx-auto mb-4" />
          <p className="text-gray-500">Loading your dashboard...</p>
        </div>
      </div>
    );
  }

  // Error state
  if (isError) {
    return (
      <div className="flex items-center justify-center min-h-[400px]">
        <div className="text-center">
          <AlertCircle className="h-8 w-8 text-red-500 mx-auto mb-4" />
          <h2 className="text-xl font-semibold text-gray-900 mb-2">Error Loading Dashboard</h2>
          <p className="text-gray-500 mb-4">
            {error?.message || 'Unable to load your performance data'}
          </p>
        </div>
      </div>
    );
  }

  // Default athlete data for hero when athlete is still loading
  // Construct fullName from firstName + lastName since EnhancedUser doesn't have fullName
  const heroAthlete = athlete ? {
    id: athlete.id,
    firstName: athlete.firstName,
    lastName: athlete.lastName,
    fullName: athlete.fullName,
  } : {
    id: athleteId || '',
    firstName: user?.firstName || '',
    lastName: user?.lastName || '',
    fullName: user ? `${user.firstName} ${user.lastName}`.trim() : 'Athlete',
  };

  // Empty state
  if (!dashboardData || dashboardData.measurements.length === 0) {
    return (
      <div className="max-w-4xl mx-auto px-4 sm:px-6">
        {/* Hero */}
        <AthleteHomeHero
          athlete={heroAthlete}
          measurementCount={0}
          lastMeasurementDate={null}
        />

        {isWellnessEnabled && (
          <div className="mt-6">
            <PendingTasksBanner />
          </div>
        )}

        {/* Empty state message */}
        <div className="mt-8 text-center py-12 bg-white rounded-lg shadow-sm border border-gray-200">
          <BarChart3 className="h-12 w-12 text-gray-300 mx-auto mb-4" />
          <h2 className="text-xl font-semibold text-gray-900 mb-2">No verified results yet</h2>
          <p className="text-gray-500 max-w-md mx-auto">
            Once your coach records and verifies your results, you'll see your progress,
            personal records and recaps here.
          </p>
          <p className="text-gray-500 max-w-md mx-auto mt-2">
            Results you entered yourself are on{' '}
            <Link href="/my-measurements" className="text-blue-600 hover:underline">
              My Measurements
            </Link>
            .
          </p>
        </div>
      </div>
    );
  }

  const renderMetricCard = (metric: string) => {
    const metricConfig = availableMetrics.find(m => m.code === metric);
    return (
      <MetricProgressCard
        key={metric}
        metric={metric}
        displayName={metricConfig?.label || metric}
        measurements={measurementsByMetric[metric] || []}
        units={metricConfig?.unit ?? ""}
        personalRecord={dashboardData.personalRecords.find(pr => pr.metric === metric)}
        isDerived={metricConfig?.isDerived}
        dependentMetrics={metricConfig?.dependentMetrics}
        dependentMetricLabels={metricLabelMap}
        explanation={explanations[metric]}
        metricType={metricConfig?.metricType}
        isYouth={isYouth}
        standing={standings[metric]}
        ageConfirmed={!!athlete}
        allMeasurements={dashboardData.measurements}
        showGrowthNote={!!athlete && isYouth}
      />
    );
  };

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 space-y-6">
      {/* Wellness check-ins: first, so a form review never pushes it off a phone screen */}
      {isWellnessEnabled && <PendingTasksBanner />}

      {/* Coach form reviews: read-only, hides itself when the server says no */}
      {athleteId && <FormReviewsCard key={athleteId} athleteId={athleteId} athleteName={athlete?.fullName ?? 'you'} mode="athlete" className="bg-card" />}

      {/* Athlete Home Hero */}
      <AthleteHomeHero
        athlete={heroAthlete}
        measurementCount={dashboardData.measurementsThisMonth}
        lastMeasurementDate={dashboardData.lastMeasurementDate}
      />

      {/* Book Session CTA */}
      <div className="bg-blue-50 border border-blue-200 rounded-lg px-4 py-3">
        <p className="text-sm font-medium text-blue-900">Ready for your next session?</p>
        <p className="text-xs text-blue-700">
          Contact {viewOrganization.organizationName ?? 'your coach'} to book your next training session.
        </p>
      </div>

      {/* Rolling 4-week recap */}
      <FourWeekRecapCard measurements={dashboardData.measurements} isYouth={isYouth} ageConfirmed={!!athlete} />

      {/* Last session in plain sentences */}
      <LastSessionCard measurements={dashboardData.measurements} isYouth={isYouth} ageConfirmed={!!athlete} />

      {/* Performance Metrics (includes PRs): grouped by category, most recently tested first inside a group */}
      <MetricGroupGrid
        codes={metricOrder.recent}
        categories={metricCategories}
        loading={metricsLoading}
        sortWithinGroup="input"
        headingLevel={2}
        renderCard={renderMetricCard}
      />

      {/* Tests with no result in the last 180 days */}
      {metricOrder.older.length > 0 && (
        <Collapsible data-testid="older-tests">
          <CollapsibleTrigger className="group flex items-center gap-2 text-sm font-medium text-gray-700 hover:text-gray-900">
            <ChevronDown className="h-4 w-4 transition-transform group-data-[state=open]:rotate-180" aria-hidden="true" />
            Older tests ({metricOrder.older.length})
          </CollapsibleTrigger>
          <CollapsibleContent className="mt-4">
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {metricOrder.older.map(renderMetricCard)}
            </div>
          </CollapsibleContent>
        </Collapsible>
      )}

      <AthleteRunCards athleteId={athleteId} athleteName={athlete?.fullName ?? 'you'} measurements={dashboardData.measurements} canAdd={false} />

      {/* Goals Section */}
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold text-gray-900 flex items-center gap-2">
            <Target className="h-5 w-5 text-blue-600" />
            My Goals
          </h2>
          <Link href="/my-goals" className="text-sm text-blue-600 hover:underline flex items-center gap-1">
            View all <ArrowRight className="h-4 w-4" />
          </Link>
        </div>

        {activeGoals.length > 0 ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {activeGoals.slice(0, 3).map((goal: Goal) => (
              <GoalProgressCard
                key={goal.id}
                goal={{
                  id: goal.id,
                  userId: goal.userId,
                  metric: goal.metric,
                  goalType: goal.goalType as unknown as GoalType,
                  status: goal.status as unknown as GoalStatus,
                  targetValue: typeof goal.targetValue === 'string' ? parseFloat(goal.targetValue) : Number(goal.targetValue),
                  baselineValue: typeof goal.baselineValue === 'string' ? parseFloat(goal.baselineValue) : Number(goal.baselineValue),
                  currentValue: typeof goal.currentValue === 'string' ? parseFloat(goal.currentValue) : Number(goal.currentValue),
                  targetDate: goal.targetDate,
                  createdAt: typeof goal.createdAt === 'string' ? goal.createdAt : goal.createdAt.toISOString(),
                  achievedAt: goal.achievedAt ? (typeof goal.achievedAt === 'string' ? goal.achievedAt : goal.achievedAt.toISOString()) : undefined,
                  notes: goal.notes ?? undefined,
                }}
                compact
              />
            ))}
          </div>
        ) : (
          <Card className="hover:shadow-md transition-shadow">
            <CardContent className="p-6 text-center">
              <Target className="h-12 w-12 text-gray-300 mx-auto mb-3" />
              <h3 className="font-medium text-gray-900 mb-1">No Active Goals</h3>
              <p className="text-sm text-gray-500 mb-4">Set your first goal to track progress</p>
              <Link href="/my-goals">
                <Button variant="outline" size="sm">
                  Set a Goal
                </Button>
              </Link>
            </CardContent>
          </Card>
        )}
      </div>

      {/* Compact Cards Row */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {/* Peer Comparison (How You Compare): never under 14 or without a birth date (server guard: #828) */}
        {user?.id && athleteId && !isYouth && (
          <PeerComparisonCard
            userId={user.id}
            athleteId={athleteId}
            availableMetrics={testedMetrics}
            compact
          />
        )}

        {/* Achievements (compact) */}
        {user?.id && viewOrganization.organizationId && (
          <AchievementsCard userId={user.id} organizationId={viewOrganization.organizationId} compact />
        )}
        {viewOrganization.needsChoice && <ChooseOrganizationHint toSee="your achievements" />}

        {/* Wellness Status */}
        <WellnessStatusCard
          wellnessEnabled={isWellnessEnabled}
          wellnessData={wellnessData ?? null}
        />
      </div>
    </div>
  );
}
