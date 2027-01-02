/**
 * Compare runs across athletes (AM-FEAT-040). Coach / org admin of the organization in the path, or a site admin.
 * Athletes and parents never see another athlete's runs.
 */
import type { Express, Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
import { flyBoardQuerySchema, headToHeadQuerySchema, scatterQuerySchema } from '@shared/run-comparison';
import { requireAuth } from '../middleware';
import { hasOrgRole } from '../permissions/measurement-helpers';
import { RATE_LIMITS, RATE_LIMIT_WINDOW_MS } from '../constants/rate-limits';
import { flyBoard, headToHead, scatter } from '../services/run-comparison-service';

const limiter = rateLimit({
  windowMs: RATE_LIMIT_WINDOW_MS,
  // Every pick is a request, so more room than the report limit, counted per signed-in user (runs after requireAuth)
  limit: RATE_LIMITS.ANALYTICS * 4,
  keyGenerator: (req) => req.session.user!.id,
  message: { message: 'Too many requests, please try again later.' },
  standardHeaders: 'draft-7',
  legacyHeaders: false,
});

/** The role in the organization of the path, never the session role */
async function requireOrgCoach(req: Request, res: Response): Promise<boolean> {
  if (await hasOrgRole(req.session.user!, req.params.organizationId, 'coach')) return true;
  res.status(403).json({ message: 'Access denied - coach or org admin required in this organization' });
  return false;
}

export function registerRunComparisonRoutes(app: Express) {
  app.get('/api/organizations/:organizationId/run-comparison', requireAuth, limiter, async (req, res) => {
    try {
      if (!(await requireOrgCoach(req, res))) return;
      const query = headToHeadQuerySchema.safeParse(req.query);
      if (!query.success) return res.status(400).json({ message: 'athleteIds must list 1 to 6 athletes' });
      res.json(await headToHead(req.params.organizationId, query.data.athleteIds));
    } catch (error) {
      console.error('Run comparison error:', error);
      res.status(500).json({ message: 'Failed to load runs' });
    }
  });

  app.get('/api/organizations/:organizationId/run-comparison/fly', requireAuth, limiter, async (req, res) => {
    try {
      if (!(await requireOrgCoach(req, res))) return;
      const query = flyBoardQuerySchema.safeParse(req.query);
      if (!query.success) return res.status(400).json({ message: 'Invalid team, date or unit' });
      res.json(await flyBoard(req.params.organizationId, query.data.unit, query.data.teamId, query.data.date));
    } catch (error) {
      console.error('Run comparison error:', error);
      res.status(500).json({ message: 'Failed to load runs' });
    }
  });

  app.get('/api/organizations/:organizationId/run-comparison/scatter', requireAuth, limiter, async (req, res) => {
    try {
      if (!(await requireOrgCoach(req, res))) return;
      const query = scatterQuerySchema.safeParse(req.query);
      if (!query.success) return res.status(400).json({ message: 'Invalid team or run-in' });
      res.json(await scatter(req.params.organizationId, query.data.runIn, query.data.teamId));
    } catch (error) {
      console.error('Run comparison error:', error);
      res.status(500).json({ message: 'Failed to load runs' });
    }
  });
}
