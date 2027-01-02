/**
 * My Dashboard Page
 *
 * Displays the athlete's dynamic performance data (verified results only):
 * In this order (owner decision):
 * - Welcome hero with streak tracking, then the wellness check-in strip
 * - Form reviews posted in the last 14 days
 * - Last session in plain sentences, then the 4-week recap
 * - Goal tracking
 * - Metric progress cards, most recently tested first; tests older than 180 days collapsed;
 *   each says where the best result stands (tier / peers at 14+, above or below average under 14); run cards
 * - Earlier form reviews
 * - Peer comparison (14+ only) and achievements, then the book-a-session link (only when sessions are available)
 *
 * With no verified results: hero, wellness strip, new form reviews, the message, earlier reviews.
 *
 * This page is for athletes viewing their own performance data.
 * Static info (name, contact) is on /my-profile.
 */

import { useMemo } from 'react';
import { useAuth } from '@/lib/auth';
import { useAthleteViewOrganization } from '@/lib/athlete-org-context';
import { useAthleteContext } from '@/hooks/useAthleteContext';
import { useAthleteDashboardData, type DashboardData } from '@/hooks/useAthleteDashboardData';
import { useAthleteProfile } from '@/hooks/useAthleteProfile';
import { useAthleteMetricStanding } from '@/hooks/useAthleteMetricStanding';
import { useActiveGoals, GoalStatus, GoalType } from '@/hooks/useGoals';
import { useAvailableMetrics } from '@/hooks/use-available-metrics';
import { useAthleteMetricExplanations } from '@/hooks/useAthleteMetricExplanations';
import { useFamilySessionAccess } from '@/lib/family-sessions-api';
import { AthleteHomeHero } from '@/components/athlete/AthleteHomeHero';
import { FormReviewsCard } from '@/components/athlete/FormReviewsCard';
import { LastSessionCard } from '@/components/athlete/LastSessionCard';
import { FourWeekRecapCard } from '@/components/athlete/FourWeekRecapCard';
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
import type { Goal } from '@shared/schema';

export default function MyDashboardPage() {
  const { user, isLoading: authLoading } = useAuth();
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
  const { data: activeGoals = [], isSuccess: goalsLoaded } = useActiveGoals();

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

  // Same signal as the sidebar's session links
  const { data: familySessions } = useFamilySessionAccess(!!user?.id && !user.isSiteAdmin);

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

  const formReviews = (show: 'new' | 'older') =>
    athleteId && (
      <FormReviewsCard athleteId={athleteId} athleteName={athlete?.fullName ?? 'you'} mode="athlete" show={show} className="bg-card" />
    );

  // Empty state
  if (!dashboardData || dashboardData.measurements.length === 0) {
    return (
      <div className="max-w-4xl mx-auto px-4 sm:px-6 space-y-6">
        {/* Hero */}
        <AthleteHomeHero
          athlete={heroAthlete}
          measurementCount={0}
          lastMeasurementDate={null}
        />

        <PendingTasksBanner />

        {formReviews('new')}

        {/* Empty state message */}
        <div className="text-center py-12 bg-white rounded-lg shadow-sm border border-gray-200">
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

        {formReviews('older')}
      </div>
    );
  }

  const showPeers = !!user?.id && !!athleteId && !isYouth;
  const showAchievements = !!user?.id && !!viewOrganization.organizationId;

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
      {/* Welcome banner: always first (owner decision) */}
      <AthleteHomeHero
        athlete={heroAthlete}
        measurementCount={dashboardData.measurementsThisMonth}
        lastMeasurementDate={dashboardData.lastMeasurementDate}
      />

      {/* Wellness check-ins: above the form reviews, so a review never pushes them further down */}
      <PendingTasksBanner />

      {/* Form reviews posted in the last 14 days: read-only, no card when there are none */}
      {formReviews('new')}

      {/* Last session in plain sentences */}
      <LastSessionCard measurements={dashboardData.measurements} isYouth={isYouth} ageConfirmed={!!athlete} />

      {/* Rolling 4-week recap */}
      <FourWeekRecapCard measurements={dashboardData.measurements} isYouth={isYouth} ageConfirmed={!!athlete} />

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
        ) : goalsLoaded && (
          <Card>
            <CardContent className="flex items-center justify-between gap-3 px-4 py-3">
              <p className="text-sm text-gray-500">No active goals</p>
              <Button asChild variant="outline" size="sm" className="min-h-11 shrink-0">
                <Link href="/my-goals">Set a Goal</Link>
              </Button>
            </CardContent>
          </Card>
        )}
      </div>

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

      {/* Form reviews older than 14 days */}
      {formReviews('older')}

      {/* Compact Cards Row: no empty grid when there is nothing to put in it */}
      {(showPeers || showAchievements || viewOrganization.needsChoice) && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6" data-testid="compact-cards">
          {/* Peer Comparison (How You Compare): never under 14 or without a birth date (server guard: #828) */}
          {showPeers && (
            <PeerComparisonCard
              userId={user!.id}
              athleteId={athleteId!}
              availableMetrics={testedMetrics}
              compact
            />
          )}

          {/* Achievements (compact) */}
          {showAchievements && (
            <AchievementsCard userId={user!.id} organizationId={viewOrganization.organizationId!} compact />
          )}
          {viewOrganization.needsChoice && <ChooseOrganizationHint toSee="your achievements" />}
        </div>
      )}

      {familySessions?.available && !user?.isSiteAdmin && (
        <Link
          href="/my-sessions"
          className="flex min-h-11 items-center justify-between gap-2 bg-blue-50 border border-blue-200 rounded-lg px-4 py-3 text-sm font-medium text-blue-900 hover:bg-blue-100"
        >
          Ready for your next session? <ArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
        </Link>
      )}
    </div>
  );
}
