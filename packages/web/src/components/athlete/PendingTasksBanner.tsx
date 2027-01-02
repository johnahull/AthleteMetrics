/**
 * PendingTasksBanner Component
 *
 * Wellness strip of the athlete dashboard: pending one-time questionnaires,
 * otherwise the optional anytime check-in (AM-FEAT-027), which is never "due".
 *
 * Features:
 * - Fetches pending wellness requests via React Query
 * - Only renders when there are active, non-expired requests
 * - Shows count of pending questionnaires
 * - Provides CTA button to navigate to the requests page
 * - Dismiss button with 24-hour snooze (localStorage), one-time notice only
 * - Reappears after 24 hours or when new requests arrive
 */

import { useState, useEffect, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'wouter';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { ClipboardCheck, ArrowRight, X } from 'lucide-react';
import { format } from 'date-fns';
import { useAuth } from '@/lib/auth';
import type { WellnessRequest } from '@shared/wellness-types';
import { z } from 'zod';

const DISMISS_KEY = 'wellness-tasks-dismissed';
const DISMISS_DURATION_MS = 24 * 60 * 60 * 1000; // 24 hours

// Zod schema for localStorage data validation (prevents XSS via malicious browser extensions)
const dismissDataSchema = z.object({
  dismissedAt: z.number().int().positive(),
  requestIds: z.array(z.string().uuid()),
});

const localToday = () => format(new Date(), 'yyyy-MM-dd');

interface DismissData {
  dismissedAt: number;
  requestIds: string[];
}

export function PendingTasksBanner() {
  const { user } = useAuth();
  const [isDismissed, setIsDismissed] = useState(false);
  // Same local calendar day that wellness-submit.tsx sends as the entry date
  const [today, setToday] = useState(localToday);

  // Nothing re-renders at midnight by itself; timers are throttled in a hidden tab, so also check on return
  useEffect(() => {
    const update = () => setToday(localToday());
    document.addEventListener('visibilitychange', update);
    const timer = setInterval(update, 60 * 1000);
    return () => {
      document.removeEventListener('visibilitychange', update);
      clearInterval(timer);
    };
  }, []);

  // Fetch pending requests using React Query
  // Uses same query key as wellness-my-requests.tsx for cache sharing
  const { data: requests, isLoading } = useQuery<WellnessRequest[]>({
    queryKey: ['wellness-my-requests', user?.id],
    queryFn: async () => {
      const res = await fetch('/api/wellness/my-requests');
      if (!res.ok) throw new Error('Failed to fetch wellness requests');
      return res.json();
    },
    enabled: !!user,
    staleTime: 30 * 1000, // Consider stale after 30 seconds
    refetchOnWindowFocus: 'always', // off app-wide; a check-in made in another tab must show on return
  });

  // Filter to only active, non-expired requests (memoized to prevent re-render loops)
  const openRequests = useMemo(() =>
    requests?.filter(r =>
      r.status === 'active' &&
      (!r.expiresAt || new Date(r.expiresAt) >= new Date())
    ) || [],
    [requests]
  );
  // Standing (anytime) requests are optional and never "due": they are not counted or dismissed
  const pendingRequests = useMemo(() => openRequests.filter(r => !r.isStanding), [openRequests]);
  const anytimeRequests = openRequests.filter(r => r.isStanding);

  // Check if banner should be dismissed based on localStorage
  useEffect(() => {
    if (pendingRequests.length === 0) {
      setIsDismissed(false);
      return;
    }

    const dismissDataStr = localStorage.getItem(DISMISS_KEY);
    if (!dismissDataStr) {
      setIsDismissed(false);
      return;
    }

    try {
      const parsedData = JSON.parse(dismissDataStr);

      // Validate with Zod schema to prevent XSS via malicious localStorage data
      const validationResult = dismissDataSchema.safeParse(parsedData);
      if (!validationResult.success) {
        console.warn('Invalid dismiss data in localStorage:', validationResult.error);
        localStorage.removeItem(DISMISS_KEY);
        setIsDismissed(false);
        return;
      }

      const dismissData = validationResult.data;
      const now = Date.now();
      const timeSinceDismiss = now - dismissData.dismissedAt;

      // Check if 24 hours have passed
      if (timeSinceDismiss > DISMISS_DURATION_MS) {
        // Expired - clear and show banner
        localStorage.removeItem(DISMISS_KEY);
        setIsDismissed(false);
        return;
      }

      // Check if there are new requests (not in the dismissed list)
      const currentRequestIds = pendingRequests.map(r => r.id);
      const hasNewRequests = currentRequestIds.some(id => !dismissData.requestIds.includes(id));

      if (hasNewRequests) {
        // New requests arrived - clear dismiss and show banner
        localStorage.removeItem(DISMISS_KEY);
        setIsDismissed(false);
      } else {
        // Still dismissed
        setIsDismissed(true);
      }
    } catch (error) {
      console.error('Failed to parse dismiss data:', error);
      localStorage.removeItem(DISMISS_KEY);
      setIsDismissed(false);
    }
  }, [pendingRequests]);

  // Handle dismiss click
  const handleDismiss = () => {
    const dismissData: DismissData = {
      dismissedAt: Date.now(),
      requestIds: pendingRequests.map(r => r.id),
    };
    localStorage.setItem(DISMISS_KEY, JSON.stringify(dismissData));
    setIsDismissed(true);
  };

  const showPending = pendingRequests.length > 0 && !isDismissed;
  if (isLoading || (!showPending && anytimeRequests.length === 0)) {
    return null;
  }

  const pendingCount = pendingRequests.length;
  const checkedIn = anytimeRequests.every(r => r.lastEntryDate === today);

  return (
    <Alert
      role="region"
      aria-label="Wellness check-in"
      className={showPending ? 'bg-blue-50 border-blue-200' : 'bg-card'}
      data-testid="pending-tasks-banner"
    >
      <ClipboardCheck className={`h-4 w-4 ${showPending ? 'text-blue-600' : 'text-gray-500'}`} aria-hidden="true" />
      {showPending && (
        <Button
          variant="ghost"
          size="icon"
          className="absolute top-1 right-1 h-11 w-11 text-blue-600 hover:text-blue-800 hover:bg-blue-100"
          onClick={handleDismiss}
          data-testid="dismiss-banner"
          aria-label="Dismiss for 24 hours"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </Button>
      )}
      <h2 className={`mb-1 font-medium leading-none tracking-tight ${showPending ? 'pr-10 text-blue-800' : 'text-gray-900'}`}>
        {showPending ? 'Wellness Check-In Needed' : 'Wellness check-in'}
      </h2>
      <AlertDescription className={`flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 ${showPending ? 'sm:pr-10 text-blue-700' : 'text-gray-600'}`}>
        <span className={showPending ? 'pr-10 sm:pr-0' : undefined}>
          {showPending
            ? `You have ${pendingCount} wellness questionnaire${pendingCount > 1 ? 's' : ''} to complete.`
            : checkedIn ? 'Checked in today' : 'Best done on waking.'}
        </span>
        <Button
          asChild
          variant="outline"
          size="sm"
          className={`shrink-0 ${showPending ? 'border-blue-300 text-blue-700 hover:bg-blue-100' : ''}`}
        >
          <Link href="/wellness/my-requests">
            {showPending ? 'Complete Now' : checkedIn ? 'Update' : 'Check in'}
            <ArrowRight className="h-4 w-4 ml-1" aria-hidden="true" />
          </Link>
        </Button>
      </AlertDescription>
    </Alert>
  );
}
