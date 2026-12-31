/**
 * Error Sanitization: the server's error handler must not leak details in production
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { errorHandler } from '../../packages/api/middleware/error-handler';

const secret = 'database connection failed at /var/app/db.ts:42';

function appThrowing(props: object) {
  const app = express();
  app.get('/test', () => {
    throw Object.assign(new Error(secret), props);
  });
  app.use(errorHandler);
  return app;
}

describe('errorHandler', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it.each([
    [400, 'Bad Request'],
    [401, 'Unauthorized'],
    [403, 'Forbidden'],
    [404, 'Not Found'],
    [409, 'Conflict'],
    [422, 'Validation Error'],
    [429, 'Too Many Requests'],
    [500, 'Internal Server Error'],
    [503, 'Service Unavailable'],
    [418, 'Internal Server Error'],
  ])('replaces the message of a %i in production', async (status, message) => {
    vi.stubEnv('NODE_ENV', 'production');
    const response = await request(appThrowing({ status })).get('/test');
    expect(response.status).toBe(status);
    expect(response.body).toEqual({ message });
  });

  it('uses statusCode, and 500 when there is neither', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    expect((await request(appThrowing({ statusCode: 403 })).get('/test')).status).toBe(403);
    expect((await request(appThrowing({})).get('/test')).status).toBe(500);
  });

  it('keeps the message in development', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    const response = await request(appThrowing({ status: 400 })).get('/test');
    expect(response.body).toEqual({ message: secret });
  });

  it('does not throw after answering, which would make express close the connection', () => {
    vi.stubEnv('NODE_ENV', 'development');
    const json = vi.fn();
    const res = { headersSent: false, status: () => ({ json }) } as unknown as express.Response;
    expect(() => errorHandler(new Error(secret), {} as express.Request, res, vi.fn())).not.toThrow();
    expect(json).toHaveBeenCalledWith({ message: secret });
  });
});
