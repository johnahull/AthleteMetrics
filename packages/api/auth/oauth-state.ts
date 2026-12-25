/**
 * Login-CSRF protection for Google and Apple sign-in. Starting a sign-in sets a random state in a signed, short-lived
 * cookie and sends the same state to the provider; the callback is accepted only if both come back equal. The session
 * cannot hold it: its cookie is SameSite=Strict, so it is missing when the provider sends the browser back.
 */

import crypto from 'crypto';
import type { CookieOptions, Request, Response, NextFunction } from 'express';
import { timingSafeTokenCompare } from '../utils/security';

type OAuthProvider = 'google' | 'apple';

const MAX_AGE_MS = 10 * 60 * 1000;

/** Length of the random part. Callers may append a return path after it; that part is not covered by the check. */
export const OAUTH_STATE_LENGTH = 64;

function stateCookie(provider: OAuthProvider): { name: string; options: CookieOptions } {
  // Apple answers with a cross-site POST: only a SameSite=None cookie is sent with it, and browsers require Secure for that
  const apple = provider === 'apple';
  const secure = apple || !!process.env.APP_URL?.startsWith('https:');
  return {
    // __Host- stops another subdomain from planting its own cookie; browsers accept the prefix only with Secure
    name: `${secure ? '__Host-' : ''}oauth_state_${provider}`,
    options: { httpOnly: true, secure, sameSite: apple ? 'none' : 'lax', path: '/' },
  };
}

const sign = (provider: OAuthProvider, value: string) =>
  crypto.createHmac('sha256', process.env.SESSION_SECRET!).update(`oauth-state:${provider}:${value}`).digest('hex');

/** Set the state cookie and return the state to send to the provider. */
export function issueOAuthState(res: Response, provider: OAuthProvider): string {
  const state = crypto.randomBytes(32).toString('hex');
  const value = `${state}.${Date.now() + MAX_AGE_MS}`;
  const { name, options } = stateCookie(provider);
  res.cookie(name, `${value}.${sign(provider, value)}`, { ...options, maxAge: MAX_AGE_MS });
  return state;
}

/** Refuse a callback that does not belong to a sign-in started in this browser, before passport uses its code. */
export function requireOAuthState(provider: OAuthProvider) {
  return (req: Request, res: Response, next: NextFunction) => {
    const { name, options } = stateCookie(provider);
    const cookie = req.headers.cookie?.split(/; */).find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1) ?? '';
    const [expected = '', expires = '', signature = ''] = cookie.split('.');
    const state = provider === 'apple' ? req.body?.state : req.query.state;

    const valid = typeof state === 'string' &&
      timingSafeTokenCompare(signature, sign(provider, `${expected}.${expires}`)) &&
      Number(expires) > Date.now() &&
      timingSafeTokenCompare(state.slice(0, OAUTH_STATE_LENGTH), expected);
    if (!valid) {
      console.warn(`[OAuth Security] Refused a ${provider} callback without a matching state`);
      return res.redirect('/login?error=oauth_failed');
    }

    res.clearCookie(name, options);
    next();
  };
}
