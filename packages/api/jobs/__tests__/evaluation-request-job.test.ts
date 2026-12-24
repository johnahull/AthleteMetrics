import { afterEach, describe, expect, it, vi } from 'vitest';

const { schedule, stop, cleanUp } = vi.hoisted(() => ({ schedule: vi.fn(), stop: vi.fn(), cleanUp: vi.fn() }));
vi.mock('node-cron', () => ({ default: { schedule } }));
vi.mock('../../services/evaluation-request-service', () => ({ cleanUpEvaluationRequests: cleanUp }));
import { startEvaluationRequestJob, stopEvaluationRequestJob } from '../evaluation-request-job';

describe('evaluation request job', () => {
  afterEach(() => stopEvaluationRequestJob());

  it('runs every hour, survives a database error without logging it, and can be stopped', async () => {
    schedule.mockReturnValue({ stop });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    startEvaluationRequestJob();
    startEvaluationRequestJob();
    expect(schedule).toHaveBeenCalledTimes(1);
    const [when, run] = schedule.mock.calls[0];
    expect(when).toMatch(/^\d+ \* \* \* \*$/);
    cleanUp.mockRejectedValueOnce(new Error('params: Sam Lee'));
    await run();
    expect(JSON.stringify(log.mock.calls)).not.toContain('Sam');
    await run();
    expect(cleanUp).toHaveBeenCalledTimes(2);
    stopEvaluationRequestJob();
    expect(stop).toHaveBeenCalledTimes(1);
  });
});
