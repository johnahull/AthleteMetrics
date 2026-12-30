/** Live profile routes: username checks share the strict window */
import { describe, it, expect } from 'vitest';
import express from 'express';
import request from 'supertest';
import { registerUserRoutes } from '../../packages/api/routes/user-routes';
import { RATE_LIMITS, RATE_LIMIT_WINDOW_MS } from '../../packages/api/constants/rate-limits';

describe('GET /api/users/check-username limit', () => {
  it('advertises the shared username-check window', async () => {
    const app = express();
    registerUserRoutes(app);
    const res = await request(app).get('/api/users/check-username');
    expect(res.headers['ratelimit-policy']).toBe(`${RATE_LIMITS.USERNAME_CHECK};w=${RATE_LIMIT_WINDOW_MS / 1000}`);
  });
});
