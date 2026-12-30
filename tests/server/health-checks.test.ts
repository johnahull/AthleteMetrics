/**
 * Health check endpoints, with the database mocked
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import packageJson from '../../package.json';

const execute = vi.hoisted(() => vi.fn());
vi.mock('../../packages/api/db', () => ({ db: { execute } }));

import { registerHealthRoutes } from '../../packages/api/routes/health-routes';

const app = express();
registerHealthRoutes(app);

beforeEach(() => {
  execute.mockReset().mockResolvedValue({ rows: [] });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('GET /api/health/liveness', () => {
  it('answers without touching the database', async () => {
    execute.mockRejectedValue(new Error('down'));
    const response = await request(app).get('/api/health/liveness');
    expect(response.status).toBe(200);
    expect(response.body.status).toBe('alive');
    expect(execute).not.toHaveBeenCalled();
  });
});

describe.each([
  ['/api/health/readiness', 'ready', 'not_ready'],
  ['/api/health', 'healthy', 'unhealthy'],
])('GET %s', (path, up, down) => {
  it('reports the version when the database answers', async () => {
    const response = await request(app).get(path);
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ status: up, database: 'connected', version: packageJson.version });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['production', 'Database connection failed'],
    ['development', 'password authentication failed'],
  ])('answers 503 when the database is down (%s)', async (env, error) => {
    vi.stubEnv('NODE_ENV', env);
    execute.mockRejectedValue(new Error('password authentication failed'));
    const response = await request(app).get(path);
    expect(response.status).toBe(503);
    expect(response.body).toMatchObject({ status: down, database: 'disconnected', error });
  });
});
