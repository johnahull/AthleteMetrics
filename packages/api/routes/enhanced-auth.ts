import { Router, Request, Response, NextFunction } from 'express';
import { verifyUserPassword } from '../auth/pending-password';
import { COPPA_LOGIN_BLOCKED_STATUSES } from '@shared/coppa-utils';
import { storage } from '../storage';
import { AuthSecurity } from '../auth/security';
import { PasswordResetService } from '../auth/password-reset';
import { RoleManager } from '../auth/role-manager';
import { requirePermission } from '../permissions/index';
import { requireAuth } from '../middleware';
import { regenerateSession, saveSession } from '../lib/session-helpers';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { shouldSkipRateLimiting } from '../utils/rate-limit-utils';
import { z } from 'zod';
import { resolveGateDecision } from '../middleware/profile-completion-gate';
import { isPlaceholderEmail } from '@shared/email-utils';
import { verifyLiveSession } from '../auth/live-session';

// Per-IP throttle for the sensitive enhanced-auth endpoints. These previously
// had no rate limiting, allowing credential stuffing / reset-token probing that
// bypassed the protections on the primary /api/auth/* flow.
const enhancedAuthLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  message: { success: false, message: 'Too many attempts, please try again in 15 minutes' },
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => shouldSkipRateLimiting(req, 'auth'),
});

// Looser limiter for /change-password: it's an authenticated, post-login action
// (not a credential-stuffing/token-probing target), so it shouldn't share the
// 5/15min budget with unauthenticated login and reset attempts.
const changePasswordLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  message: { success: false, message: 'Too many attempts, please try again in 15 minutes' },
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => shouldSkipRateLimiting(req, 'auth'),
});

// A verification email goes to whatever address the account claims, which can be a stranger's: a limit per account, and
// one per address for somebody with several accounts.
const verificationEmailLimit = {
  windowMs: 60 * 60 * 1000,
  limit: 5,
  message: { success: false, message: 'Too many verification emails, please try again in an hour' },
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req: Request) => shouldSkipRateLimiting(req, 'auth'),
};
const verificationEmailPerAccount = rateLimit({
  ...verificationEmailLimit,
  keyGenerator: (req) => req.session?.user?.id ?? ipKeyGenerator(req.ip ?? 'unknown'),
});
const verificationEmailPerAddress = rateLimit({
  ...verificationEmailLimit,
  keyGenerator: (_req, res) => res.locals.verificationEmail.trim().toLowerCase(),
});

const router = Router();

// Enhanced login with MFA support, account lockout, and security logging
router.post('/login', enhancedAuthLimiter, async (req: Request, res: Response) => {
  try {
    const { username, password, mfaToken, rememberMe = false } = req.body;
    const ipAddress = req.ip || req.connection.remoteAddress || '0.0.0.0';
    const userAgent = req.get('User-Agent');

    // Validate required fields
    if (!username || !password) {
      return res.status(400).json({
        success: false,
        message: 'Username and password are required'
      });
    }

    // Find user by username or email
    let user = await storage.getUserByUsername(username);
    if (!user) {
      // Try email lookup if username lookup failed
      user = await storage.getUserByEmail(username);
      if (!user) {
        return res.status(401).json({
          success: false,
          message: 'Invalid username or password'
        });
      }
    }

    // SECURITY: Use generic error message to prevent account enumeration (OAuth users may not have a password)
    if (!user.password) {
      return res.status(401).json({
        success: false,
        message: 'Invalid username or password'
      });
    }

    // Account lockout keyed on the user id: reserve the attempt atomically BEFORE comparing the password
    const reservation = await AuthSecurity.reserveLoginAttempt(user, ipAddress, userAgent);
    if (!reservation.allowed) {
      return res.status(423).json({
        success: false,
        accountLocked: true,
        lockUntil: reservation.lockUntil.toISOString(),
        message: `Account locked due to multiple failed attempts. Try again after ${reservation.lockUntil.toLocaleTimeString()}.`
      });
    }

    const isPasswordValid = await verifyUserPassword(password, user.password);
    if (!isPasswordValid) {
      await AuthSecurity.recordFailedLogin(user, ipAddress, userAgent);
      return res.status(401).json({
        success: false,
        message: 'Invalid username or password'
      });
    }

    // Same account checks as /api/auth/login, after the password so they reveal nothing to a guesser
    if (user.isActive === false) {
      await AuthSecurity.releaseLoginAttempt(user);
      return res.status(403).json({
        success: false,
        message: 'Your account has been deactivated. Please contact your administrator.'
      });
    }
    if ((COPPA_LOGIN_BLOCKED_STATUSES as readonly string[]).includes(user.coppaStatus)) {
      await AuthSecurity.releaseLoginAttempt(user);
      return res.status(403).json({
        success: false,
        coppaStatus: user.coppaStatus,
        message: 'This account cannot sign in until parental consent is in place'
      });
    }

    // Check if email verification is required
    if (user.isEmailVerified === false) {
      await AuthSecurity.releaseLoginAttempt(user);
      return res.status(403).json({
        success: false,
        requiresEmailVerification: true,
        message: 'Please verify your email address before signing in'
      });
    }

    // Check for MFA requirement
    if (user.mfaEnabled === true) {
      if (!mfaToken) {
        await AuthSecurity.releaseLoginAttempt(user);
        return res.status(200).json({
          requiresMFA: true,
          message: 'Multi-factor authentication required'
        });
      }

      // Verify MFA token
      const isMFAValid = user.mfaSecret && AuthSecurity.verifyMFAToken(user.mfaSecret, mfaToken);
      if (!isMFAValid) {
        // Try backup codes
        const isBackupValid = await AuthSecurity.verifyBackupCode(user.id, mfaToken);
        if (!isBackupValid) {
          await AuthSecurity.recordFailedLogin(user, ipAddress, userAgent);
          return res.status(401).json({
            success: false,
            message: 'Invalid authentication code'
          });
        }
      }
    }

    // Successful login - create session and update records
    const sessionToken = await AuthSecurity.createLoginSession(user.id, ipAddress, userAgent, rememberMe);
    await AuthSecurity.recordSuccessfulLogin(user.id, ipAddress, userAgent);

    // Get user's organization data first for session setup
    let userRole = 'guest';
    let primaryOrganizationId: string | undefined;
    const hasLinkedChildren = await storage.isParentAccount(user.id);

    if (user.isSiteAdmin === true) {
      userRole = 'site_admin';
    } else {
      // Try to get organization role and primary org
      const userOrgs = await storage.getUserOrganizations(user.id);
      if (userOrgs.length > 0) {
        userRole = userOrgs[0].role;
        primaryOrganizationId = userOrgs[0].organizationId;
      } else if (hasLinkedChildren) {
        userRole = 'parent';
      }
    }

    // Regenerate the session before storing auth state to prevent session
    // fixation (mirrors login, registration and the OAuth flow). Must run before
    // assigning sessionToken/user since regenerate() replaces the session.
    await regenerateSession(req);

    // Set session cookie
    req.session.sessionToken = sessionToken;
    req.session.user = {
      id: user.id,
      username: user.username,
      email: user.emails?.[0] || '',
      firstName: user.firstName,
      lastName: user.lastName,
      role: userRole,
      emailVerified: user.isEmailVerified === true,
      isSiteAdmin: user.isSiteAdmin === true,
      primaryOrganizationId: primaryOrganizationId,
      athleteId: userRole === 'athlete' ? user.id : undefined
    };
    
    let redirectUrl = '/dashboard';
    if (userRole === 'site_admin') redirectUrl = '/admin';
    else if (userRole === 'org_admin') redirectUrl = '/organization';
    else if (userRole === 'coach') redirectUrl = '/coaching';
    else if (userRole === 'athlete') redirectUrl = '/my-dashboard';
    else if (userRole === 'parent') redirectUrl = '/parent-dashboard';

    // Persist the regenerated session before responding (avoids a Set-Cookie
    // vs response-body race with the client's next request).
    const { missing } = await resolveGateDecision(req);
    await saveSession(req);

    return res.status(200).json({
      success: true,
      user: { ...req.session.user, missingProfileFields: missing, hasLinkedChildren },
      redirectUrl,
      message: 'Login successful'
    });
  } catch (error) {
    console.error('Login error:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error'
    });
  }
});

// Enhanced logout with session revocation
router.post('/logout', async (req: Request, res: Response) => {
  try {
    const sessionToken = req.session?.sessionToken;
    
    if (sessionToken) {
      await AuthSecurity.revokeSession(sessionToken);
    }
    
    req.session.destroy((err) => {
      if (err) {
        console.error('Session destruction error:', err);
      }
    });

    res.clearCookie('connect.sid');
    
    return res.status(200).json({
      success: true,
      message: 'Logged out successfully'
    });
  } catch (error) {
    console.error('Logout error:', error);
    return res.status(500).json({
      success: false,
      message: 'Error during logout'
    });
  }
});

// Password reset request
router.post('/forgot-password', enhancedAuthLimiter, async (req: Request, res: Response) => {
  try {
    const { email } = req.body;
    const ipAddress = req.ip || req.connection.remoteAddress || '0.0.0.0';
    const userAgent = req.get('User-Agent');

    if (!email) {
      return res.status(400).json({
        success: false,
        message: 'Email is required'
      });
    }

    const result = await PasswordResetService.requestPasswordReset(email, ipAddress, userAgent);
    
    return res.status(200).json(result);
  } catch (error) {
    console.error('Password reset request error:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error'
    });
  }
});

// Validate password reset token
router.post('/validate-reset-token', enhancedAuthLimiter, async (req: Request, res: Response) => {
  try {
    const { token } = req.body;

    if (!token) {
      return res.status(400).json({
        valid: false,
        message: 'Token is required'
      });
    }

    const validation = await PasswordResetService.validateResetToken(token);
    
    return res.status(200).json(validation);
  } catch (error) {
    console.error('Token validation error:', error);
    return res.status(500).json({
      valid: false,
      message: 'Internal server error'
    });
  }
});

// Complete password reset
router.post('/reset-password', enhancedAuthLimiter, async (req: Request, res: Response) => {
  try {
    const { token, newPassword } = req.body;
    const ipAddress = req.ip || req.connection.remoteAddress || '0.0.0.0';
    const userAgent = req.get('User-Agent');

    if (!token || !newPassword) {
      return res.status(400).json({
        success: false,
        message: 'Token and new password are required'
      });
    }

    const result = await PasswordResetService.resetPassword(token, newPassword, ipAddress, userAgent);
    
    return res.status(200).json(result);
  } catch (error) {
    console.error('Password reset error:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error'
    });
  }
});

// Change password (authenticated users)
router.post('/change-password', changePasswordLimiter, requireAuth, async (req: Request, res: Response) => {
  try {
    const user = req.session?.user;
    if (!user) {
      // requireAuth also lets the legacy admin session (no users row) through
      return res.status(400).json({
        success: false,
        message: 'Password change is not available for the legacy admin account'
      });
    }

    const { currentPassword, newPassword } = req.body;
    const ipAddress = req.ip || req.connection.remoteAddress || '0.0.0.0';
    const userAgent = req.get('User-Agent');

    if (!currentPassword || !newPassword) {
      return res.status(400).json({
        success: false,
        message: 'Current password and new password are required'
      });
    }

    const result = await PasswordResetService.changePassword(
      user.id,
      currentPassword,
      newPassword,
      ipAddress,
      userAgent,
      req.sessionID
    );
    // This session stays signed in: it is newer than the password change (see verifyLiveSession)
    if (result.success) req.session.authenticatedAt = Date.now();

    const status = result.success ? 200 : result.code === 'internal' ? 500 : 400;
    return res.status(status).json(result);
  } catch (error) {
    console.error('Password change error:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error'
    });
  }
});

// Email verification request
router.post('/request-email-verification', requireAuth, verificationEmailPerAccount, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const user = req.session?.user;
    if (!user) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required'
      });
    }

    // Only an address of the signed-in account: the token is for this account and is emailed to the address.
    const account = await storage.getUser(user.id);
    const ownEmails = (account?.emails ?? []).filter((e) => !isPlaceholderEmail(e));
    const requested = typeof req.body?.email === 'string' ? req.body.email.trim() : '';
    const email = requested
      ? ownEmails.find((e) => e.toLowerCase() === requested.toLowerCase())
      : ownEmails[0];
    if (!email) {
      return res.status(400).json({
        success: false,
        message: 'Choose an email address of your own account'
      });
    }
    res.locals.verificationEmail = email;
    return next();
  } catch (error) {
    console.error('Email verification request error:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error'
    });
  }
}, verificationEmailPerAddress, async (req: Request, res: Response) => {
  try {
    const result = await PasswordResetService.requestEmailVerification(
      req.session.user!.id,
      res.locals.verificationEmail,
      req.ip || req.connection.remoteAddress || '0.0.0.0',
      req.get('User-Agent')
    );
    
    return res.status(200).json(result);
  } catch (error) {
    console.error('Email verification request error:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error'
    });
  }
});

// Verify email address
router.post('/verify-email', async (req: Request, res: Response) => {
  try {
    const { token } = req.body;
    const ipAddress = req.ip || req.connection.remoteAddress || '0.0.0.0';
    const userAgent = req.get('User-Agent');

    if (!token) {
      return res.status(400).json({
        success: false,
        message: 'Verification token is required'
      });
    }

    // An impersonating admin is not the account holder, so that session never counts as the account's own
    // A session the live check rejects proves nothing either
    const signedInUserId = req.session?.isImpersonating || !(await verifyLiveSession(req)) ? undefined : req.session?.user?.id;
    const result = await PasswordResetService.verifyEmail(token, ipAddress, userAgent, signedInUserId);
    
    return res.status(200).json(result);
  } catch (error) {
    console.error('Email verification error:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error'
    });
  }
});

// Get user's security events
router.get('/security-events', requireAuth, async (req: Request, res: Response) => {
  try {
    const user = req.session?.user;
    if (!user) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required'
      });
    }

    const limit = parseInt(req.query.limit as string) || 50;
    const events = await AuthSecurity.getUserSecurityEvents(user.id, limit);
    
    return res.status(200).json({
      success: true,
      events
    });
  } catch (error) {
    console.error('Security events error:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error'
    });
  }
});

// Role management endpoints
router.post('/assign-role', requireAuth, requirePermission('MANAGE_USERS'), async (req: Request, res: Response) => {
  try {
    const { targetUserId, newRole, organizationId } = req.body;
    const assignerId = req.session?.user?.id;
    const ipAddress = req.ip || req.connection.remoteAddress || '0.0.0.0';

    if (!targetUserId || !newRole) {
      return res.status(400).json({
        success: false,
        error: 'Target user ID and new role are required'
      });
    }

    if (!assignerId) {
      return res.status(401).json({
        success: false,
        error: 'Authentication required'
      });
    }

    const result = await RoleManager.assignRole(
      assignerId,
      targetUserId,
      newRole,
      organizationId || (req as any).organizationId || '',
      ipAddress
    );
    
    return res.status(200).json(result);
  } catch (error) {
    console.error('Role assignment error:', error);
    return res.status(500).json({
      success: false,
      error: 'Internal server error'
    });
  }
});

router.get('/user-permissions/:organizationId', requireAuth, async (req: Request, res: Response) => {
  try {
    const user = req.session?.user;
    if (!user) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required'
      });
    }

    const { organizationId } = req.params;
    const permissions = await RoleManager.getUserPermissions(user.id, organizationId);
    
    return res.status(200).json({
      success: true,
      permissions
    });
  } catch (error) {
    console.error('User permissions error:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error'
    });
  }
});

export default router;