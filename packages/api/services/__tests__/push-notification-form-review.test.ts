import { describe, it, expect, vi } from 'vitest';
import { PushNotificationService } from '../push-notification-service';

vi.mock('web-push', () => ({ setVapidDetails: vi.fn(), sendNotification: vi.fn() }));

const enabled = (prefs: Record<string, unknown> | null) =>
  (new PushNotificationService({} as any) as any).isTypeEnabled(prefs, 'form_review');

describe('isTypeEnabled(form_review)', () => {
  it('follows pushFormReviews', () => {
    expect(enabled({ pushFormReviews: true })).toBe(true);
    expect(enabled({ pushFormReviews: false })).toBe(false);
  });
  it('is enabled when the user has no preferences row', () => {
    expect(enabled(null)).toBe(true);
  });
});
