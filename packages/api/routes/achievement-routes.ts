/**
 * Achievement management routes
 *
 * SECURITY MODEL:
 * - Anyone authenticated can view achievement definitions
 * - Athletes can only view their own achievements
 * - Coaches/org admins can view achievements for athletes in their organization (read-only)
 * - Site admins can view all achievements (read-only)
 */

import type { Express } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { storage } from '../storage';
import { requireAuth } from '../middleware';
import { isSiteAdmin } from '../utils/auth-helpers';
import { athleteOrgIds, readerOrgIds } from '../permissions/measurement-helpers';
import { differenceInDays } from 'date-fns';

// UUID validation schema
const userIdSchema = z.string().uuid().optional();

// Rate limiting for achievement endpoints
const achievementLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  limit: 100, // Limit each IP to 100 achievement requests per windowMs
  message: { message: 'Too many achievement requests, please try again later.' },
  standardHeaders: 'draft-7',
  legacyHeaders: false,
});

export function registerAchievementRoutes(app: Express) {
  /**
   * Get all achievement definitions
   * Anyone authenticated can view available achievements
   */
  app.get('/api/achievements', achievementLimiter, requireAuth, async (req, res) => {
    try {
      const achievements = await storage.getAchievementDefinitions({ isActive: true });

      res.json({ achievements });
    } catch (error) {
      console.error('Get achievements error:', error);
      res.status(500).json({ message: 'Failed to fetch achievements' });
    }
  });

  /**
   * Get user's unlocked achievements
   * Athletes can only view their own achievements, in the organization `organizationId` (one of theirs; default: the first)
   * Coaches/admins can view achievements for athletes in their organization
   */
  app.get('/api/achievements/user', achievementLimiter, requireAuth, async (req, res) => {
    try {
      const currentUser = req.session.user;
      if (!currentUser?.id) {
        return res.status(401).json({ message: 'User not authenticated' });
      }

      const { userId } = req.query;
      const userIsSiteAdmin = isSiteAdmin(currentUser);

      // Validate userId format if provided
      if (userId) {
        const parseResult = userIdSchema.safeParse(userId);
        if (!parseResult.success) {
          return res.status(400).json({ message: 'Invalid userId format - must be a valid UUID' });
        }
      }

      // Determine which user's achievements to fetch
      let targetUserId: string;
      let organizationId: string;

      if (userId && typeof userId === 'string' && userId !== currentUser.id) {
        // Another user's achievements: coach / org admin in an organization the athlete belongs to (the role there,
        // never the session role), or site admin
        targetUserId = userId;
        if (userIsSiteAdmin) {
          // Site admin can view any user's achievements, in the user's first organization
          const userOrgs = await storage.getUserOrganizations(userId);
          if (userOrgs.length === 0) {
            return res.status(403).json({ message: 'Access denied' });
          }
          organizationId = userOrgs[0].organizationId;
        } else {
          // Team organizations first (the order used before), then memberships, so a member on no team is covered
          const orgIds = await athleteOrgIds(userId);
          const readable = await readerOrgIds(currentUser, orgIds);
          const sharedOrgId = orgIds.find(orgId => readable.has(orgId));
          if (!sharedOrgId) {
            return res.status(403).json({
              message: 'Access denied',
            });
          }
          organizationId = sharedOrgId;
        }
      } else {
        // No userId specified, or your own - return current user's achievements
        targetUserId = currentUser.id;
        const { organizationId: requestedOrgId } = req.query;
        if (requestedOrgId !== undefined && typeof requestedOrgId !== 'string') {
          return res.status(400).json({ message: 'organizationId must be a string' });
        }
        const userOrgs = await storage.getUserOrganizations(currentUser.id);
        // The requested organization, otherwise the first one by name
        const ownOrg = requestedOrgId === undefined ? userOrgs[0] : userOrgs.find(org => org.organizationId === requestedOrgId);
        if (!ownOrg) {
          return res.status(403).json({ message: 'Access denied' });
        }
        organizationId = ownOrg.organizationId;
      }

      const achievements = await storage.getUserAchievements(targetUserId, organizationId!);

      res.json({ achievements });
    } catch (error) {
      console.error('Get user achievements error:', error);
      res.status(500).json({ message: 'Failed to fetch user achievements' });
    }
  });

  /**
   * Get recently unlocked achievements (last 7 days)
   * For displaying celebration notifications
   */
  app.get('/api/achievements/recent', achievementLimiter, requireAuth, async (req, res) => {
    try {
      const currentUser = req.session.user;
      if (!currentUser?.id) {
        return res.status(401).json({ message: 'User not authenticated' });
      }

      // Get user's organization
      const userOrgs = await storage.getUserOrganizations(currentUser.id);
      if (userOrgs.length === 0) {
        return res.json({ achievements: [] });
      }

      const organizationId = userOrgs[0].organizationId;

      // Get all achievements
      const allAchievements = await storage.getUserAchievements(currentUser.id, organizationId);

      // Filter to recent (within 7 days)
      const now = new Date();
      const recentAchievements = allAchievements.filter(achievement => {
        const daysSince = differenceInDays(now, new Date(achievement.unlockedAt));
        return daysSince <= 7;
      });

      res.json({ achievements: recentAchievements });
    } catch (error) {
      console.error('Get recent achievements error:', error);
      res.status(500).json({ message: 'Failed to fetch recent achievements' });
    }
  });
}
