/**
 * Unit tests for wellness-scheduled-job.ts
 *
 * Follows wellness-digest-job.test.ts pattern:
 * vi.hoisted() for mock fns, vi.mock() for dependencies.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const {
  mockSchedule,
  mockStop,
  mockGetDueScheduledRequests,
  mockActivateScheduledRequest,
  mockGetSchedulesDueNow,
  mockUpdateScheduleAfterRun,
  mockSendWellnessRequestNotifications,
  mockCreateWellnessRequest,
  mockGenerateMagicLinkToken,
  mockComputeNextRunAt,
  mockFilterTargetsToOrganization,
  mockIsTemplateUsableBy,
  mockGetWellnessTemplate,
  mockUpdateWellnessSchedule,
  mockCheckWellnessEnabled,
} = vi.hoisted(() => ({
  mockFilterTargetsToOrganization: vi.fn(),
  mockIsTemplateUsableBy: vi.fn(),
  mockGetWellnessTemplate: vi.fn(),
  mockUpdateWellnessSchedule: vi.fn(),
  mockCheckWellnessEnabled: vi.fn(),
  mockSchedule: vi.fn(),
  mockStop: vi.fn(),
  mockGetDueScheduledRequests: vi.fn(),
  mockActivateScheduledRequest: vi.fn(),
  mockGetSchedulesDueNow: vi.fn(),
  mockUpdateScheduleAfterRun: vi.fn(),
  mockSendWellnessRequestNotifications: vi.fn(),
  mockCreateWellnessRequest: vi.fn(),
  mockGenerateMagicLinkToken: vi.fn(),
  mockComputeNextRunAt: vi.fn(),
}));

vi.mock('../../middleware/require-wellness-enabled', () => ({
  checkWellnessEnabled: mockCheckWellnessEnabled,
}));

vi.mock('node-cron', () => ({
  default: { schedule: mockSchedule },
}));

vi.mock('../../repositories/wellness-repository', () => ({
  wellnessRepository: {
    getDueScheduledRequests: mockGetDueScheduledRequests,
    activateScheduledRequest: mockActivateScheduledRequest,
    getSchedulesDueNow: mockGetSchedulesDueNow,
    updateScheduleAfterRun: mockUpdateScheduleAfterRun,
    updateWellnessSchedule: mockUpdateWellnessSchedule,
  },
}));

vi.mock('../../services/wellness-notification-service', () => ({
  sendWellnessRequestNotifications: mockSendWellnessRequestNotifications,
}));

vi.mock('../../storage', () => ({
  storage: {
    createWellnessRequest: mockCreateWellnessRequest,
    getWellnessTemplate: mockGetWellnessTemplate,
  },
}));

vi.mock('../../auth/wellness-access', () => ({
  WellnessAccessService: {
    generateMagicLinkToken: mockGenerateMagicLinkToken,
  },
}));

vi.mock('../../lib/wellness-schedule-utils', () => ({
  computeNextRunAt: mockComputeNextRunAt,
}));

vi.mock('../../lib/wellness-org-scope', () => ({
  filterTargetsToOrganization: mockFilterTargetsToOrganization,
  isTemplateUsableBy: mockIsTemplateUsableBy,
}));

import {
  startWellnessScheduledJob,
  stopWellnessScheduledJob,
  isScheduledJobRunning,
  __resetJobStateForTesting,
} from '../wellness-scheduled-job';

describe('Wellness Scheduled Job', () => {
  const mockDb = {
    execute: vi.fn().mockResolvedValue([{ exists: true }]),
  } as any;

  beforeEach(() => {
    vi.clearAllMocks();
    mockSchedule.mockReturnValue({ stop: mockStop });
    mockGetDueScheduledRequests.mockResolvedValue([]);
    mockGetSchedulesDueNow.mockResolvedValue([]);
    mockSendWellnessRequestNotifications.mockResolvedValue({});
    mockGenerateMagicLinkToken.mockReturnValue('mock-token');
    mockFilterTargetsToOrganization.mockImplementation(async (_org: string, athleteIds: string[] = [], teamIds: string[] = []) => ({ athleteIds, teamIds }));
    mockGetWellnessTemplate.mockResolvedValue({ id: 'tmpl-1', organizationId: 'org-1' });
    mockIsTemplateUsableBy.mockReturnValue(true);
    mockCheckWellnessEnabled.mockResolvedValue({ enabled: true });
    stopWellnessScheduledJob();
    __resetJobStateForTesting(); // Reset job state between tests
  });

  afterEach(() => {
    stopWellnessScheduledJob();
  });

  describe('startWellnessScheduledJob', () => {
    it('should schedule a cron job', () => {
      const task = startWellnessScheduledJob(mockDb);
      expect(task).not.toBeNull();
      expect(mockSchedule).toHaveBeenCalledWith('* * * * *', expect.any(Function));
    });

    it('should stop existing job before starting new one', () => {
      startWellnessScheduledJob(mockDb);
      startWellnessScheduledJob(mockDb);
      expect(mockStop).toHaveBeenCalled();
    });

    it('should return the scheduled task', () => {
      const task = startWellnessScheduledJob(mockDb);
      expect(task).toHaveProperty('stop');
    });
  });

  describe('stopWellnessScheduledJob', () => {
    it('should stop a running job', () => {
      startWellnessScheduledJob(mockDb);
      stopWellnessScheduledJob();
      expect(mockStop).toHaveBeenCalled();
    });

    it('should not throw when no job is running', () => {
      expect(() => stopWellnessScheduledJob()).not.toThrow();
    });
  });

  describe('Phase 1 — one-time scheduled requests', () => {
    it('should activate due requests and send notifications', async () => {
      const mockRequest = {
        id: 'req-1',
        templateId: 'tmpl-1',
        distributionMethod: 'magic_link',
        targetAthleteIds: ['a-1'],
        targetTeamIds: null,
        expiresAt: new Date(),
        requestedBy: 'user-1',
        organizationId: 'org-1',
      };
      const activated = { ...mockRequest, status: 'active' };

      mockGetDueScheduledRequests.mockResolvedValue([mockRequest]);
      mockActivateScheduledRequest.mockResolvedValue(activated);

      startWellnessScheduledJob(mockDb);
      const cronCallback = mockSchedule.mock.calls[0][1];
      await cronCallback();

      expect(mockActivateScheduledRequest).toHaveBeenCalledWith('req-1');
      expect(mockSendWellnessRequestNotifications).toHaveBeenCalledWith(
        activated,
        expect.objectContaining({ templateId: 'tmpl-1' }),
        'user-1',
        'org-1'
      );
    });

    it('should skip when no due requests', async () => {
      mockGetDueScheduledRequests.mockResolvedValue([]);

      startWellnessScheduledJob(mockDb);
      const cronCallback = mockSchedule.mock.calls[0][1];
      await cronCallback();

      expect(mockActivateScheduledRequest).not.toHaveBeenCalled();
    });

    it('should handle individual failure gracefully', async () => {
      const req1 = { id: 'r1', templateId: 't1', distributionMethod: 'magic_link', requestedBy: 'u1', organizationId: 'o1', targetAthleteIds: null, targetTeamIds: null, expiresAt: null };
      const req2 = { id: 'r2', templateId: 't2', distributionMethod: 'magic_link', requestedBy: 'u2', organizationId: 'o2', targetAthleteIds: null, targetTeamIds: null, expiresAt: null };

      mockGetDueScheduledRequests.mockResolvedValue([req1, req2]);
      mockActivateScheduledRequest
        .mockRejectedValueOnce(new Error('DB error'))
        .mockResolvedValueOnce({ ...req2, status: 'active' });

      startWellnessScheduledJob(mockDb);
      const cronCallback = mockSchedule.mock.calls[0][1];
      await expect(cronCallback()).resolves.not.toThrow();
      expect(mockActivateScheduledRequest).toHaveBeenCalledTimes(2);
    });

    it('should skip notification when requestedBy is null', async () => {
      const req = { id: 'r1', templateId: 't1', distributionMethod: 'magic_link', requestedBy: null, organizationId: 'o1', targetAthleteIds: null, targetTeamIds: null, expiresAt: null };
      mockGetDueScheduledRequests.mockResolvedValue([req]);
      mockActivateScheduledRequest.mockResolvedValue({ ...req, status: 'active' });

      startWellnessScheduledJob(mockDb);
      const cronCallback = mockSchedule.mock.calls[0][1];
      await cronCallback();

      expect(mockActivateScheduledRequest).toHaveBeenCalled();
      expect(mockSendWellnessRequestNotifications).not.toHaveBeenCalled();
    });
  });

  describe('Phase 2 — recurring schedules', () => {
    const mockScheduleRecord = {
      id: 'sched-1',
      organizationId: 'org-1',
      templateId: 'tmpl-1',
      createdBy: 'user-1',
      distributionMethod: 'athlete_account',
      targetAthleteIds: ['a-1'],
      targetTeamIds: null,
      requiresAuth: false,
      recurrenceType: 'daily',
      daysOfWeek: null,
      customIntervalDays: null,
      scheduledTime: '09:00',
      timezone: 'UTC',
      endDate: null,
      maxOccurrences: 10,
      occurrencesSent: 2,
    };

    it('should create a request from schedule and send notifications', async () => {
      const createdRequest = { id: 'new-req', publicToken: 'tok' };
      mockGetSchedulesDueNow.mockResolvedValue([mockScheduleRecord]);
      mockCreateWellnessRequest.mockResolvedValue(createdRequest);
      mockComputeNextRunAt.mockReturnValue(new Date('2025-06-16T09:00:00Z'));

      startWellnessScheduledJob(mockDb);
      const cronCallback = mockSchedule.mock.calls[0][1];
      await cronCallback();

      expect(mockCreateWellnessRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          organizationId: 'org-1',
          templateId: 'tmpl-1',
          status: 'active',
        })
      );
      expect(mockSendWellnessRequestNotifications).toHaveBeenCalled();
    });

    it('uses only targets of the schedule organization and still advances the schedule', async () => {
      const nextRun = new Date('2025-06-16T09:00:00Z');
      mockGetSchedulesDueNow.mockResolvedValue([{ ...mockScheduleRecord, targetAthleteIds: ['a-1', 'a-other'], targetTeamIds: ['t-1', 't-other'] }]);
      mockFilterTargetsToOrganization.mockResolvedValue({ athleteIds: ['a-1'], teamIds: ['t-1'] });
      mockCreateWellnessRequest.mockResolvedValue({ id: 'new-req', publicToken: 'tok' });
      mockComputeNextRunAt.mockReturnValue(nextRun);

      startWellnessScheduledJob(mockDb);
      const cronCallback = mockSchedule.mock.calls[0][1];
      await cronCallback();

      expect(mockFilterTargetsToOrganization).toHaveBeenCalledWith('org-1', ['a-1', 'a-other'], ['t-1', 't-other']);
      expect(mockCreateWellnessRequest).toHaveBeenCalledWith(
        expect.objectContaining({ targetAthleteIds: ['a-1'], targetTeamIds: ['t-1'] })
      );
      expect(mockSendWellnessRequestNotifications).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ targetAthleteIds: ['a-1'], targetTeamIds: ['t-1'] }),
        'user-1',
        'org-1'
      );
      expect(mockUpdateScheduleAfterRun).toHaveBeenCalledWith('sched-1', nextRun, 3);
    });

    it('pauses a schedule whose template is not usable by its organization, without creating a request', async () => {
      mockGetSchedulesDueNow.mockResolvedValue([mockScheduleRecord]);
      mockIsTemplateUsableBy.mockReturnValue(false);

      startWellnessScheduledJob(mockDb);
      const cronCallback = mockSchedule.mock.calls[0][1];
      await cronCallback();

      expect(mockCreateWellnessRequest).not.toHaveBeenCalled();
      expect(mockSendWellnessRequestNotifications).not.toHaveBeenCalled();
      expect(mockUpdateWellnessSchedule).toHaveBeenCalledWith('sched-1', { status: 'paused' });
    });

    it('should increment occurrences and update nextRunAt', async () => {
      const nextRun = new Date('2025-06-16T09:00:00Z');
      mockGetSchedulesDueNow.mockResolvedValue([mockScheduleRecord]);
      mockCreateWellnessRequest.mockResolvedValue({ id: 'r', publicToken: 't' });
      mockComputeNextRunAt.mockReturnValue(nextRun);

      startWellnessScheduledJob(mockDb);
      const cronCallback = mockSchedule.mock.calls[0][1];
      await cronCallback();

      expect(mockUpdateScheduleAfterRun).toHaveBeenCalledWith('sched-1', nextRun, 3);
    });

    it('should mark completed when nextRunAt is null', async () => {
      mockGetSchedulesDueNow.mockResolvedValue([mockScheduleRecord]);
      mockCreateWellnessRequest.mockResolvedValue({ id: 'r', publicToken: 't' });
      mockComputeNextRunAt.mockReturnValue(null);

      startWellnessScheduledJob(mockDb);
      const cronCallback = mockSchedule.mock.calls[0][1];
      await cronCallback();

      expect(mockUpdateScheduleAfterRun).toHaveBeenCalledWith('sched-1', null, 3);
    });

    it('should set 24h expiresAt on created request', async () => {
      mockGetSchedulesDueNow.mockResolvedValue([mockScheduleRecord]);
      mockCreateWellnessRequest.mockResolvedValue({ id: 'r', publicToken: 't' });
      mockComputeNextRunAt.mockReturnValue(new Date());

      const before = Date.now();
      startWellnessScheduledJob(mockDb);
      const cronCallback = mockSchedule.mock.calls[0][1];
      await cronCallback();

      const callArgs = mockCreateWellnessRequest.mock.calls[0][0];
      const expiresAt = callArgs.expiresAt as Date;
      const diff = expiresAt.getTime() - before;
      // Should be approximately 24 hours (within 5 seconds tolerance)
      expect(diff).toBeGreaterThan(24 * 60 * 60 * 1000 - 5000);
      expect(diff).toBeLessThan(24 * 60 * 60 * 1000 + 5000);
    });

    it('should skip when no schedules are due', async () => {
      mockGetSchedulesDueNow.mockResolvedValue([]);

      startWellnessScheduledJob(mockDb);
      const cronCallback = mockSchedule.mock.calls[0][1];
      await cronCallback();

      expect(mockCreateWellnessRequest).not.toHaveBeenCalled();
    });

    it('should NOT advance schedule on individual failure', async () => {
      mockGetSchedulesDueNow.mockResolvedValue([mockScheduleRecord]);
      mockCreateWellnessRequest.mockRejectedValue(new Error('DB fail'));

      startWellnessScheduledJob(mockDb);
      const cronCallback = mockSchedule.mock.calls[0][1];
      await expect(cronCallback()).resolves.not.toThrow();

      expect(mockUpdateScheduleAfterRun).not.toHaveBeenCalled();
    });
  });

  describe('organizations with wellness off', () => {
    const due = {
      id: 'sched-off', organizationId: 'org-off', templateId: 'tmpl-1', createdBy: 'user-1',
      distributionMethod: 'athlete_account', recurrenceType: 'daily', scheduledTime: '09:00',
      timezone: 'UTC', occurrencesSent: 2,
    };
    const run = async () => {
      startWellnessScheduledJob(mockDb);
      await mockSchedule.mock.calls[0][1]();
    };

    it('leaves a one-time request pending', async () => {
      mockCheckWellnessEnabled.mockResolvedValue({ enabled: false, disabledBy: 'org_admin' });
      mockGetDueScheduledRequests.mockResolvedValue([{ id: 'r1', organizationId: 'org-off', requestedBy: 'u1' }]);

      await run();

      expect(mockCheckWellnessEnabled).toHaveBeenCalledWith('org-off');
      expect(mockActivateScheduledRequest).not.toHaveBeenCalled();
      expect(mockSendWellnessRequestNotifications).not.toHaveBeenCalled();
    });

    it('advances a recurring schedule without sending or counting an occurrence', async () => {
      const nextRun = new Date('2025-06-16T09:00:00Z');
      mockCheckWellnessEnabled.mockResolvedValue({ enabled: false, disabledBy: 'site_admin' });
      mockGetSchedulesDueNow.mockResolvedValue([due]);
      mockComputeNextRunAt.mockReturnValue(nextRun);

      await run();

      expect(mockCreateWellnessRequest).not.toHaveBeenCalled();
      expect(mockSendWellnessRequestNotifications).not.toHaveBeenCalled();
      expect(mockUpdateScheduleAfterRun).toHaveBeenCalledWith('sched-off', nextRun, 2);
    });

    it('keeps a recurring schedule due when the setting cannot be read', async () => {
      mockCheckWellnessEnabled.mockResolvedValue({ enabled: false });
      mockGetSchedulesDueNow.mockResolvedValue([due]);

      await run();

      expect(mockCreateWellnessRequest).not.toHaveBeenCalled();
      expect(mockUpdateScheduleAfterRun).not.toHaveBeenCalled();
    });
  });

  describe('isRunning guard', () => {
    it('should return false when not running', () => {
      expect(isScheduledJobRunning()).toBe(false);
    });

    it('should prevent concurrent execution', async () => {
      // Make Phase 1 hang so we can observe isRunning mid-execution
      let resolvePhase1!: () => void;
      const phase1Promise = new Promise<void>(r => { resolvePhase1 = r; });
      mockGetDueScheduledRequests.mockReturnValue(phase1Promise.then(() => []));

      startWellnessScheduledJob(mockDb);
      const cronCallback = mockSchedule.mock.calls[0][1];

      // Start first execution (will hang on Phase 1)
      const firstRun = cronCallback();
      expect(isScheduledJobRunning()).toBe(true);

      // Second invocation should return immediately (isRunning guard)
      await cronCallback();
      // Phase 1 was only entered once (the second call bailed out)
      expect(mockGetDueScheduledRequests).toHaveBeenCalledTimes(1);

      // Let first run complete
      resolvePhase1();
      await firstRun;
      expect(isScheduledJobRunning()).toBe(false);
    });
  });
});
