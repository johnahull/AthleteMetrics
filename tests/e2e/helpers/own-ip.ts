/**
 * Several routes (analytics, measurements, reports, public links) are limited per IP, and the whole suite runs from one.
 * The server trusts one proxy, so a forwarded address gives a test its own allowance. The sign-in helpers in auth.ts
 * send one; add it to a context that never signs in. The general limit is per user and skipped for localhost, so with a
 * forwarded address the test server needs a high API_RATE_LIMIT (see pr-checks.yml).
 */
export const ownIp = () => ({ 'x-forwarded-for': `10.${[0, 1, 2].map(() => Math.floor(Math.random() * 254) + 1).join('.')}` });
