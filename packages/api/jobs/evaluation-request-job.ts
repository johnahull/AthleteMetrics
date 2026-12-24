/**
 * Expires and deletes evaluation requests every hour (AM-FEAT-038). Only cleanup: every deadline is also checked by time
 * where it counts, so a missed run changes nothing for a family or a coach.
 */

import cron, { type ScheduledTask } from 'node-cron';
import { cleanUpEvaluationRequests } from '../services/evaluation-request-service';

let scheduledTask: ScheduledTask | null = null;

async function run(): Promise<void> {
  try {
    await cleanUpEvaluationRequests();
  } catch (error) {
    // Not the error itself: a database error holds the query parameters
    console.error('Evaluation request job failed:', error instanceof Error ? error.name : 'unknown error');
  }
}

export function startEvaluationRequestJob(): void {
  scheduledTask ??= cron.schedule('17 * * * *', run);
}

export function stopEvaluationRequestJob(): void {
  scheduledTask?.stop();
  scheduledTask = null;
}
