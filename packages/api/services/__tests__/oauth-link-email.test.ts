import { describe, it, expect, vi } from 'vitest';

vi.mock('../../db', () => ({ db: {} }));
vi.mock('../../storage', () => ({ storage: {} }));

import { OAuthService } from '../oauth-service';

describe('OAuth account linking email', () => {
  const signIn = async (sent: boolean) => {
    const service = new OAuthService() as any;
    service.storage = { getUsersByEmail: async () => [{ id: 'u1', emails: ['a@example.com'], firstName: 'A' }] };
    service.findUserByProviderId = async () => undefined;
    service.createAccountLinkingToken = async () => 'token';
    service.emailService = { sendAccountLinkingEmail: async () => sent };
    return service.handleGoogleAuth({ id: 'g1', emails: [{ value: 'a@example.com', verified: true }] });
  };

  it('asks to check email only when the email was sent', async () => {
    expect((await signIn(true)).requiresLinking).toBe(true);
    expect(await signIn(false)).toEqual({ success: false, error: 'OAuth authentication failed' });
  });
});
