import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { schedule, stop, sendNext, queueReminders, queueWeekly } = vi.hoisted(() => ({ schedule: vi.fn(), stop: vi.fn(), sendNext: vi.fn(), queueReminders: vi.fn(), queueWeekly: vi.fn() }));
vi.mock('node-cron', () => ({ default: { schedule } }));
vi.mock('../../services/session-email-service', () => ({ queueReminderEmails: queueReminders, queueWeeklyEmails: queueWeekly, sendNextSessionEmail: sendNext }));
import { sendDueSessionEmails, startSessionEmailJob, stopSessionEmailJob } from '../session-email-job';

describe('session email job', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    schedule.mockReturnValue({ stop });
    sendNext.mockReset().mockResolvedValue(false);
    queueReminders.mockReset().mockResolvedValue(undefined);
    queueWeekly.mockReset().mockResolvedValue(undefined);
    startSessionEmailJob();
  });
  afterEach(() => { stopSessionEmailJob(); vi.useRealTimers(); });

  it('is scheduled once, every minute, and can be stopped', () => {
    startSessionEmailJob();
    expect(schedule).toHaveBeenCalledTimes(1);
    expect(schedule).toHaveBeenCalledWith('* * * * *', sendDueSessionEmails);
    stopSessionEmailJob();
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('sends until nothing is due; a second run does not start meanwhile', async () => {
    sendNext.mockResolvedValueOnce(true).mockResolvedValueOnce(true);
    const run = sendDueSessionEmails();
    await sendDueSessionEmails();
    await vi.runAllTimersAsync();
    await run;
    expect(sendNext).toHaveBeenCalledTimes(3);
  });

  it('stops after the current email at shutdown', async () => {
    sendNext.mockResolvedValue(true);
    const run = sendDueSessionEmails();
    await vi.advanceTimersByTimeAsync(0); // the reminders are queued first
    stopSessionEmailJob();
    await vi.runAllTimersAsync();
    await run;
    expect(sendNext).toHaveBeenCalledTimes(1);
  });

  it('stopping waits for the email being sent, so the database stays open for its result', async () => {
    let sent!: (more: boolean) => void;
    sendNext.mockReturnValue(new Promise((resolve) => { sent = resolve; }));
    void sendDueSessionEmails();
    await vi.advanceTimersByTimeAsync(0);
    let stopped = false;
    const stopping = stopSessionEmailJob().then(() => { stopped = true; });
    await vi.advanceTimersByTimeAsync(5000);
    expect(stopped).toBe(false);
    sent(true);
    await vi.runAllTimersAsync();
    await stopping;
    expect(sendNext).toHaveBeenCalledTimes(1);
  });

  it('a database error does not stop later runs', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    sendNext.mockRejectedValueOnce(new Error('down'));
    await sendDueSessionEmails();
    await sendDueSessionEmails();
    expect(sendNext).toHaveBeenCalledTimes(2);
  });

  it('queues the weekly emails, then the reminders, before it sends', async () => {
    await sendDueSessionEmails();
    expect(queueWeekly.mock.invocationCallOrder[0]).toBeLessThan(queueReminders.mock.invocationCallOrder[0]);
    expect(queueReminders).toHaveBeenCalledTimes(1);
    expect(queueReminders.mock.invocationCallOrder[0]).toBeLessThan(sendNext.mock.invocationCallOrder[0]);
  });

  it.each([['weekly emails', queueWeekly], ['reminders', queueReminders]])('%s that cannot be queued do not stop the other emails, and the log holds no data', async (_name, queue) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    queue.mockRejectedValue(new Error('parent@example.com'));
    sendNext.mockResolvedValueOnce(true);
    const run = sendDueSessionEmails();
    await vi.runAllTimersAsync();
    await run;
    expect(queueReminders).toHaveBeenCalledTimes(1);
    expect(sendNext).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(log.mock.calls)).not.toContain('parent@example.com');
  });
});
