import { useLocation } from "wouter";
import { useAuth } from "@/lib/auth";
import { useQuery } from "@tanstack/react-query";
import type { SiteSettings, Organization } from "@shared/schema";
import type { UserOrganization } from "@/lib/types/user";
import { useMyPendingInvitations } from "@/lib/events-api";
import { useFamilySessionAccess } from "@/lib/family-sessions-api";
import { useUnreadReportCount } from "@/hooks/use-my-reports";
import {
  BarChart3,
  Building2,
  LayoutDashboard,
  UserCog,
  Users,
  UsersRound,
  PlusCircle,
  FileCheck,
  FileText,
  TrendingUp,
  Settings,
  Target,
  ClipboardList,
  Activity,
  Heart,
  ClipboardCheck,
  Trophy,
  Link,
  UserPlus,
  Calendar,
  CalendarClock,
  Ruler,
  Zap, Timer,
  Bot,
} from "lucide-react";
import { NavigationMenu } from "./navigation-menu";
import { UserProfileDisplay } from "./user-profile-display";
import { OrganizationDisplay } from "./organization-display";
import { OrgSwitcher } from "./athlete/OrgSwitcher";
import { useContextualLabels } from "@/hooks/useContextualLabels";



// Navigation configurations for each role
// Function to generate navigation config with contextual labels
const getNavigationConfigs = (teamLabel: string, athletesLabel: string) => ({
  site_admin: {
    default: [
      { name: "Dashboard", href: "/", icon: LayoutDashboard, tourId: "dashboard" },
      { name: "Organizations", href: "/organizations", icon: Building2, tourId: "organizations" },
      { name: "User Management", href: "/user-management", icon: UserCog, tourId: "user-management" },
      { name: "Global Athletes", href: "/global-athletes", icon: Link, testId: "global-athletes-menu-item", tourId: "global-athletes" },
      { name: "Measurements", href: "/admin/measurements", icon: Activity, testId: "admin-measurements-menu-item", tourId: "admin-measurements" },
      { name: "Wellness Templates", href: "/wellness-templates", icon: ClipboardCheck, testId: "wellness-templates-menu-item", tourId: "wellness-templates" },
      { name: "Metrics", href: "/metrics", icon: Settings, testId: "metrics-menu-item", tourId: "metrics" },
      { name: "Sports", href: "/sports", icon: Trophy, testId: "sports-menu-item", tourId: "sports" },
      { name: "Benchmarks", href: "/benchmarks", icon: Target, testId: "benchmarks-menu-item", tourId: "benchmarks" },
      { name: "Site Settings", href: "/admin", icon: Settings, testId: "site-settings-menu-item", tourId: "site-settings" }
    ],
    organization_context: [
      { name: "Dashboard", href: "/", icon: LayoutDashboard, tourId: "dashboard" },
      { name: teamLabel, href: "/teams", icon: Users, tourId: "teams" },
      { name: athletesLabel, href: "/athletes", icon: UsersRound, tourId: "athletes" },
      { name: "Data Entry", href: "/data-entry", icon: PlusCircle, tourId: "data-entry" },
      { name: "Events", href: "/events", icon: Calendar, tourId: "events" },
      { name: "Wellness", href: "/wellness", icon: Heart, tourId: "wellness" },
      { name: "Coach Analytics", href: "/coach-analytics", icon: TrendingUp, tourId: "coach-analytics" },
      { name: "Sprint F-V", href: "/sprint-fv", icon: Zap, tourId: "sprint-fv" },
      { name: "Compare Runs", href: "/compare-runs", icon: Timer, tourId: "compare-runs" },
      { name: "Reports", href: "/reports", icon: ClipboardList, tourId: "reports" },
      { name: "Measurements", href: "/publish", icon: FileCheck, tourId: "measurements" },

      { name: "Benchmarks", href: "/organizations/__ORG_ID__/benchmarks", icon: Target, tourId: "benchmarks" }
    ]
  },
  org_admin: [
    { name: "Dashboard", href: "/", icon: LayoutDashboard, tourId: "dashboard" },
    { name: teamLabel, href: "/teams", icon: Users, tourId: "teams" },
    { name: athletesLabel, href: "/athletes", icon: UsersRound, tourId: "athletes" },
    { name: "Data Entry", href: "/data-entry", icon: PlusCircle, tourId: "data-entry" },
    { name: "Events", href: "/events", icon: Calendar, tourId: "events" },
    { name: "Sessions", href: "/sessions", icon: CalendarClock, tourId: "sessions" },
    { name: "Wellness", href: "/wellness", icon: Heart, tourId: "wellness" },
    { name: "Coach Analytics", href: "/coach-analytics", icon: TrendingUp, tourId: "coach-analytics" },
    { name: "Sprint F-V", href: "/sprint-fv", icon: Zap, tourId: "sprint-fv" },
    { name: "Compare Runs", href: "/compare-runs", icon: Timer, tourId: "compare-runs" },
    { name: "Reports", href: "/reports", icon: ClipboardList, tourId: "reports" },
    { name: "Measurements", href: "/publish", icon: FileCheck, tourId: "measurements" },
    { name: "Pending AI Entries", href: "/pending-ai-entries", icon: Bot, tourId: "pending-ai-entries" },
    { name: "Benchmarks", href: "/organizations/__ORG_ID__/benchmarks", icon: Target, tourId: "benchmarks" },
    { name: "Metrics", href: "/organizations/__ORG_ID__/metrics", icon: Ruler, tourId: "metrics" },
    { name: "User Management", href: "/user-management", icon: UserCog, tourId: "user-management" },
    { name: "Settings", href: "/organizations/__ORG_ID__/settings/admin", icon: Settings, tourId: "settings" }
  ],
  coach: [
    { name: "Dashboard", href: "/", icon: LayoutDashboard, tourId: "dashboard" },
    { name: teamLabel, href: "/teams", icon: Users, tourId: "teams" },
    { name: athletesLabel, href: "/athletes", icon: UsersRound, tourId: "athletes" },
    { name: "Data Entry", href: "/data-entry", icon: PlusCircle, tourId: "data-entry" },
    { name: "Events", href: "/events", icon: Calendar, tourId: "events" },
    { name: "Sessions", href: "/sessions", icon: CalendarClock, tourId: "sessions" },
    { name: "Wellness", href: "/wellness", icon: Heart, tourId: "wellness" },
    { name: "Coach Analytics", href: "/coach-analytics", icon: TrendingUp, tourId: "coach-analytics" },
    { name: "Sprint F-V", href: "/sprint-fv", icon: Zap, tourId: "sprint-fv" },
    { name: "Compare Runs", href: "/compare-runs", icon: Timer, tourId: "compare-runs" },
    { name: "Reports", href: "/reports", icon: ClipboardList, tourId: "reports" },
    { name: "Measurements", href: "/publish", icon: FileCheck, tourId: "measurements" },
    { name: "Pending AI Entries", href: "/pending-ai-entries", icon: Bot, tourId: "pending-ai-entries" },
    { name: "Benchmarks", href: "/organizations/__ORG_ID__/benchmarks", icon: Target, tourId: "benchmarks" },
    { name: "Metrics", href: "/organizations/__ORG_ID__/metrics", icon: Ruler, tourId: "metrics" }
  ],
  athlete: (invitationBadge?: number, reportBadge?: number) => [
    { name: "My Profile", href: "/my-profile", icon: UsersRound, tourId: "my-profile" },
    { name: "Dashboard", href: "/my-dashboard", icon: LayoutDashboard, tourId: "my-dashboard" },
    { name: "Wellness", href: "/wellness/my-requests", icon: Heart, tourId: "wellness" },
    { name: "My Measurements", href: "/my-measurements", icon: ClipboardList, tourId: "my-measurements" },
    { name: "My Reports", href: "/my-reports", icon: FileText, badge: reportBadge, tourId: "my-reports" },
    { name: "My Events", href: "/my-events", icon: Calendar, badge: invitationBadge, tourId: "my-events" },
    { name: "Peer Comparison", href: "/my-peer-comparison", icon: Users, tourId: "peer-comparison" },
    { name: "My Goals", href: "/my-goals", icon: Target, tourId: "my-goals" },
    { name: "Join Organization", href: "/join", icon: UserPlus, tourId: "join-organization" }
  ],
  parent: [
    { name: "My Children", href: "/parent-dashboard", icon: Users, tourId: "parent-dashboard" },
    { name: "Link a Child", href: "/parent/link-child", icon: UserPlus, tourId: "parent-link-child" },
  ],
});

const getNavigation = (role: string, isSiteAdmin: boolean, isInOrganizationContext: boolean, user?: any, userOrganizations?: any[], organizationContext?: string, teamLabel = "Teams", athletesLabel = "Athletes", invitationBadge?: number, reportBadge?: number) => {
  // Get navigation configs with contextual labels
  const NAVIGATION_CONFIGS = getNavigationConfigs(teamLabel, athletesLabel);

  // Site admin navigation
  if (isSiteAdmin) {
    const config = isInOrganizationContext
      ? NAVIGATION_CONFIGS.site_admin.organization_context
      : NAVIGATION_CONFIGS.site_admin.default;

    // Add organization context link if needed
    if (isInOrganizationContext && organizationContext) {
      return [
        ...config,
        { name: "Settings", href: `/organizations/${organizationContext}`, icon: Settings }
      ];
    }
    return config;
  }

  // Get base navigation for role; unknown roles fall back to coach nav
  const baseConfig = NAVIGATION_CONFIGS[role as keyof typeof NAVIGATION_CONFIGS]
    || NAVIGATION_CONFIGS.coach;
  let navigation = Array.isArray(baseConfig)
    ? [...baseConfig]
    : typeof baseConfig === 'function'
    ? baseConfig(invitationBadge, reportBadge)
    : [...baseConfig.default];
  
  // Athletes now use the static /my-profile and /my-dashboard routes
  // No special handling needed - routes are already in the NAVIGATION_CONFIGS
  
  // Update org admin organization link with specific ID
  if (role === "org_admin" && userOrganizations?.[0]?.organizationId) {
    const orgId = userOrganizations[0].organizationId;
    const settingsIndex = navigation.findIndex(item => item.name === "Settings");
    if (settingsIndex !== -1) {
      navigation[settingsIndex].href = `/organizations/${orgId}/settings/admin`;
    }
  }

  // Update benchmarks link with organization ID for both org_admin and coach
  if ((role === "org_admin" || role === "coach") && userOrganizations?.[0]?.organizationId) {
    const benchmarksIndex = navigation.findIndex(item => item.name === "Benchmarks");
    if (benchmarksIndex !== -1) {
      navigation[benchmarksIndex].href = `/organizations/${userOrganizations[0].organizationId}/benchmarks`;
    }
  }

  // Update metrics link with organization ID for org_admin (editable) and coach (read-only)
  if ((role === "org_admin" || role === "coach") && userOrganizations?.[0]?.organizationId) {
    const metricsIndex = navigation.findIndex(item => item.name === "Metrics");
    if (metricsIndex !== -1) {
      navigation[metricsIndex].href = `/organizations/${userOrganizations[0].organizationId}/metrics`;
    }
  }

  // Update site admin organization context benchmarks link with organization ID
  if (isSiteAdmin && isInOrganizationContext && organizationContext) {
    const benchmarksIndex = navigation.findIndex(item => item.name === "Benchmarks");
    if (benchmarksIndex !== -1) {
      navigation[benchmarksIndex].href = `/organizations/${organizationContext}/benchmarks`;
    }
  }

  // A user of any other role who has a linked child gets the parent links too
  if (role !== "parent" && user?.hasLinkedChildren) {
    navigation = [...navigation, ...NAVIGATION_CONFIGS.parent];
  }

  return navigation;
};

// The wrapper keeps SidebarContent's data hooks from running (unauthenticated) when there is no user
export default function Sidebar({ onNavigate }: { onNavigate?: () => void } = {}) {
  const { user } = useAuth();
  if (!user) return null;
  return <SidebarContent onNavigate={onNavigate} />;
}

function SidebarContent({ onNavigate }: { onNavigate?: () => void }) {
  const [location] = useLocation();
  const { user: userData, logout } = useAuth();
  const labels = useContextualLabels(); // Get contextual labels

  // Get user's organizations for context
  const { data: userOrganizations } = useQuery<UserOrganization[]>({
    queryKey: ["/api/auth/me/organizations"],
    enabled: !!userData?.id && !userData?.isSiteAdmin,
  });

  // Fetch site settings to check wellness module status
  // Use public endpoint for non-site-admins, full endpoint for site admins
  const siteSettingsEndpoint = userData?.isSiteAdmin
    ? "/api/site-settings"
    : "/api/site-settings/public";
  const { data: siteSettings } = useQuery<SiteSettings>({
    queryKey: [siteSettingsEndpoint],
    enabled: !!userData?.id,
    staleTime: 5 * 60 * 1000, // Cache for 5 minutes
  });

  // Fetch organization to check org-level wellness status
  const organizationId = userOrganizations?.[0]?.organizationId;
  const { data: organization } = useQuery<Organization & { sessionsEnabled?: boolean }>({
    queryKey: [`/api/organizations/${organizationId}`],
    enabled: !!organizationId && !userData?.isSiteAdmin,
    staleTime: 5 * 60 * 1000, // Cache for 5 minutes
  });

  // Fetch pending invitations for athletes only
  const { data: pendingInvitations } = useMyPendingInvitations();

  // Fetch unread report count for athletes only
  const { data: unreadReportCount } = useUnreadReportCount();

  const { data: familySessions } = useFamilySessionAccess(!!userData?.id && !userData?.isSiteAdmin);

  // Don't render sidebar if no user data (after the hooks above, so their order never changes)
  if (!userData) {
    return null;
  }

  // Use the role from user session data
  const userRole = userData?.role || 'athlete';
  const isSiteAdmin = userData?.isSiteAdmin === true || userData?.role === "site_admin";

  // Extract organization ID from URL - check both organization profile and context switching
  const orgIdFromUrl = location.match(/\/organizations\/([^\/]+)/)?.[1];
  const isInOrganizationContext = !!orgIdFromUrl;

  // Calculate invitation badge count for athletes
  const invitationBadge = userRole === 'athlete' ? (pendingInvitations?.length || 0) : undefined;

  // Calculate report badge count for athletes
  const reportBadge = userRole === 'athlete' ? (unreadReportCount || 0) : undefined;

  let navigation = getNavigation(userRole, isSiteAdmin, isInOrganizationContext, userData, userOrganizations as any[], orgIdFromUrl, labels.teams, labels.athletes, invitationBadge, reportBadge);

  // Filter out Wellness link if wellness module is disabled
  const wellnessModuleEnabled = siteSettings?.wellnessModuleEnabled ?? true;
  // An athlete of several organizations may have wellness on in another one than the first
  const orgWellnessEnabled = userRole === 'athlete' && (userOrganizations?.length ?? 0) > 1
    ? userOrganizations!.some(o => o.wellnessEnabled ?? true)
    : organization?.wellnessEnabled ?? true;
  const isWellnessEnabled = wellnessModuleEnabled && orgWellnessEnabled;

  if (!isWellnessEnabled) {
    navigation = navigation.filter(item => item.name !== "Wellness");
  }

  // The AI review queue only matters once the organization has turned AI agent access on
  if (organization?.mcpEnabled !== true) {
    navigation = navigation.filter(item => item.name !== "Pending AI Entries");
  }

  // The role above is the first organization's; a coach elsewhere still needs Compare Runs (the page checks per organization)
  if (!isSiteAdmin && !navigation.some(item => item.href === "/compare-runs")
    && userOrganizations?.some(o => o.role === "coach" || o.role === "org_admin")) {
    navigation = [...navigation, { name: "Compare Runs", href: "/compare-runs", icon: Timer, tourId: "compare-runs" }];
  }

  // The family's own sessions, whatever the role: a coach may be a parent. Before the Events filter, which removes My Events.
  if (familySessions?.available && !isSiteAdmin) {
    // Item names must be unique, and a coach already has Sessions
    const item = { name: userRole === "parent" ? "Sessions" : "My Sessions", href: "/my-sessions", icon: CalendarClock, tourId: "my-sessions" };
    const events = navigation.findIndex(({ href }) => href === "/my-events");
    const at = events === -1 ? navigation.length : events + 1;
    navigation = [...navigation.slice(0, at), item, ...navigation.slice(at)];
  }

  // Filter out Events link if events module is disabled for organization
  const eventsEnabled = organization?.eventsEnabled ?? false;
  if (!eventsEnabled) {
    navigation = navigation.filter(item =>
      item.name !== "Events" && item.name !== "My Events"
    );
  }

  // Sessions are separate from Events: their own switch
  if (organization?.sessionsEnabled !== true) {
    navigation = navigation.filter(item => item.href !== "/sessions");
  }

  // Filter out Sprint F-V link if disabled at site or org level
  // Site admins bypass org-level check (org data not fetched for site admins)
  const isSprintFvEnabled = (siteSettings?.sprintFvEnabled ?? false)
    && (isSiteAdmin || (organization?.sprintFvEnabled ?? false));
  if (!isSprintFvEnabled) {
    navigation = navigation.filter(item => item.name !== "Sprint F-V");
  }

  return (
    <aside className="w-64 bg-white shadow-sm border-r border-gray-200 h-screen shrink-0 flex flex-col">
      {/* Logo */}
      <div className="p-6 border-b border-gray-200">
        <div className="flex items-center gap-x-3">
          <div className="w-10 h-10 bg-primary rounded-lg flex items-center justify-center">
            <BarChart3 className="h-6 w-6 text-white" />
          </div>
          <div className="flex-1">
            <div className="flex items-center gap-2">
              <h1 className="text-lg font-semibold text-gray-900">AthleteMetrics</h1>
              <span className="px-1.5 py-0.5 text-xs font-semibold bg-orange-100 text-orange-800 rounded border border-orange-200">
                BETA
              </span>
            </div>
            <p className="text-sm text-gray-500">
              {isInOrganizationContext && isSiteAdmin ? "Organization View" : "Analytics Platform"}
            </p>
          </div>
        </div>
      </div>

      <NavigationMenu navigation={navigation} currentLocation={location} onNavigate={onNavigate} />

      {/* Organization Switcher for Athletes */}
      {userRole === 'athlete' && (
        <div className="px-4 py-3 border-t border-gray-200">
          <OrgSwitcher />
        </div>
      )}

      <UserProfileDisplay
        user={userData}
        userRole={userRole}
        location={location}
        onLogout={logout}
      />

      <OrganizationDisplay
        organizationId={organizationId}
        userOrganizations={userOrganizations as any[]}
        isSiteAdmin={isSiteAdmin}
      />

    </aside>
  );
}