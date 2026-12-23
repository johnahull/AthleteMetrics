import type { Request } from 'express';

/**
 * Determines whether rate limiting should be skipped for a given request.
 *
 * Rate limiting is skipped for:
 * - Localhost requests (development)
 * - Test environment (NODE_ENV=test)
 * - Development/staging with bypass environment variable set
 *
 * Production safeguard: Rate limiting is NEVER bypassed in production environments,
 * regardless of environment variable settings.
 *
 * @param req - Express request object
 * @param rateLimitType - Type of rate limiting ('auth' | 'general' | 'analytics' | 'upload' | 'oauth')
 * @returns true if rate limiting should be skipped, false otherwise
 */
export function shouldSkipRateLimiting(
  req: Request,
  rateLimitType: 'auth' | 'general' | 'analytics' | 'upload' | 'oauth' = 'general'
): boolean {
  const isLocalhost = req.ip === '127.0.0.1' || req.ip === '::1' || req.ip === '::ffff:127.0.0.1';
  const isTestEnv = process.env.NODE_ENV === 'test';
  const isProduction = process.env.NODE_ENV === 'production';

  // Determine which bypass environment variable to check
  const bypassEnvVar = rateLimitType === 'analytics'
    ? process.env.BYPASS_ANALYTICS_RATE_LIMIT
    : process.env.BYPASS_GENERAL_RATE_LIMIT;

  // Only allow bypass in non-production environments
  const bypassForDev = !isProduction && bypassEnvVar === 'true';

  const shouldSkip = isLocalhost || isTestEnv || bypassForDev;

  // Log rate limit bypasses for security monitoring (except in test env to avoid noise)
  if (shouldSkip && !isTestEnv) {
    // Use route path template if available (e.g., '/api/users/:id'), otherwise strip query params
    // This prevents logging sensitive data from path parameters or request bodies
    const sanitizedPath = req.route?.path || req.path.split('?')[0];

    // Always redact IP addresses to protect PII (GDPR/CCPA compliance)
    // For IPv4: Log first 4 characters + '***' (e.g., '192.***')
    // For IPv6: Log first 4 characters + '***' (e.g., '2001***')
    // This provides sufficient information for debugging while protecting user privacy
    const redactedIp = req.ip?.substring(0, 4) + '***' || 'unknown';

    console.warn(`⚠️ Rate limiting bypassed for ${rateLimitType}:`, {
      ip: redactedIp,
      reason: isLocalhost ? 'localhost' : `BYPASS_${rateLimitType.toUpperCase()}_RATE_LIMIT env var`,
      environment: process.env.NODE_ENV,
      path: sanitizedPath
    });
  }

  return shouldSkip;
}

/**
 * Cheap session reads the web app calls on every page load. Counting them
 * against the general API limit logs users out once the budget is spent
 * (the client treats a failed /auth/me as "not signed in"). `req.path` is
 * relative to the `/api` mount.
 */
export function isSessionProbe(req: Request): boolean {
  return req.path === '/auth/me' || req.path === '/auth/me/organizations';
}

/** Default per-user budget for the general `/api` limiter, per 15-minute window. */
export const DEFAULT_API_RATE_LIMIT = 600;

/**
 * Reads a limit env value (`API_RATE_LIMIT`, `ATHLETE_RATE_LIMIT`). Only a plain positive integer is accepted;
 * anything else (unset, empty, zero, negative, junk) falls back to the default.
 */
export function getApiRateLimit(envValue: string | undefined, defaultLimit = DEFAULT_API_RATE_LIMIT): number {
  if (envValue && /^\d+$/.test(envValue)) {
    const parsed = parseInt(envValue, 10);
    if (parsed > 0) return parsed;
  }
  return defaultLimit;
}
