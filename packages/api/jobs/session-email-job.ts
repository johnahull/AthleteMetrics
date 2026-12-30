/**
 * Queues the weekly question and the day-before reminders, and sends the session emails that are due (AM-FEAT-038). Runs every minute on every
 * server: the service claims each email, so two servers never send the same one.
 */

import cron, { type ScheduledTask } from 'node-cron';
import { queueReminderEmails, queueWeeklyEmails, sendNextSessionEmail } from '../services/session-email-service';

/** Stays under the provider's limit of 2 emails per second */
const PAUSE_MS = 500;

let scheduledTask: ScheduledTask | null = null;
let running: Promise<void> | null = null;

export async function sendDueSessionEmails(): Promise<void> {
  if (running) return; // the previous minute's run is still sending
  running = run();
  await running;
}

async function run(): Promise<void> {
  // First: the reminder looks at what this queued
  try {
    await queueWeeklyEmails();
  } catch (error) {
    console.error('Weekly session emails were not queued:', error instanceof Error ? error.name : 'unknown error');
  }
  try {
    await queueReminderEmails();
  } catch (error) {
    console.error('Session reminders were not queued:', error instanceof Error ? error.name : 'unknown error');
  }
  try {
    while (scheduledTask && await sendNextSessionEmail()) await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
  } catch (error) {
    // Not the error itself: a database error holds the query parameters
    console.error('Session email job failed:', error instanceof Error ? error.name : 'unknown error');
  } finally {
    running = null;
  }
}

export function startSessionEmailJob(): void {
  scheduledTask ??= cron.schedule('* * * * *', sendDueSessionEmails);
}

/** A run in progress stops after the email it is sending; wait for it before closing the database */
export async function stopSessionEmailJob(): Promise<void> {
  scheduledTask?.stop();
  scheduledTask = null;
  await running;
}
