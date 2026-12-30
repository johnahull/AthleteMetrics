/** Every device import route lets only a coach or org admin of the organization (or a site admin) through. */
import express from 'express';
import request from 'supertest';
import { describe, it, expect, vi } from 'vitest';

const user = { id: 'u1', role: 'athlete', isSiteAdmin: false };
vi.mock('../../middleware', () => ({
  requireAuth: (req: any, _res: any, next: any) => { req.session = { user }; next(); },
}));
vi.mock('../../storage', () => ({ storage: { getUserRoles: vi.fn(async () => ['athlete']) } }));
vi.mock('../../services/device-import-service', () => ({ DeviceImportService: class {} }));

const { registerDeviceImportRoutes } = await import('../device-import-routes');
const app = express();
app.use(express.json());
registerDeviceImportRoutes(app);

const id = '00000000-0000-4000-8000-000000000000';
const base = '/api/import/device';
const denied = 'Access denied. Coach or admin role required.';

describe('device import route guards', () => {
  it.each([
    ['parse', 'Access denied. Coach or admin role required for device imports.', () => request(app).post(`${base}/parse`).field('source', 'dashr').field('organizationId', 'o1').attach('file', Buffer.from('a'), 'a.csv')],
    ['commit', denied, () => request(app).post(`${base}/commit`).send({ batchId: id, organizationId: 'o1', duplicateStrategy: 'skip', athletes: [] })],
    ['list', denied, () => request(app).get(`${base}/batches?organizationId=o1`)],
    ['detail', denied, () => request(app).get(`${base}/batches/${id}?organizationId=o1`)],
    ['rollback', denied, () => request(app).post(`${base}/batches/${id}/rollback`).send({ organizationId: 'o1' })],
  ])('%s answers 403', async (_name, message, send) => {
    const res = await send();
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ message });
  });
});
