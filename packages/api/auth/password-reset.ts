import crypto from 'crypto';
import { storage } from '../storage';
import { AuthSecurity } from './security';
import { passwordSchema } from '@shared/password-validation';
import bcrypt from 'bcrypt';
import { BCRYPT_SALT_ROUNDS } from '@shared/constants';
import { verifyUserPassword } from './pending-password';
import { globalAthleteService } from '../services/global-athlete-service';
import { emailService } from '../services/email-service';

export class PasswordResetService {
  private static readonly RESET_TOKEN_EXPIRY = 60 * 60 * 1000; // 1 hour
  private static readonly EMAIL_VERIFICATION_EXPIRY = 24 * 60 * 60 * 1000; // 24 hours

  /**
   * Request password reset
   */
  static async requestPasswordReset(
    email: string, 
    ipAddress: string, 
    userAgent?: string
  ): Promise<{ success: boolean; message: string }> {
    try {
      // Check rate limiting
      const rateLimitCheck = await AuthSecurity.checkPasswordResetRateLimit(email);
      if (!rateLimitCheck.allowed) {
        return { success: false, message: rateLimitCheck.reason! };
      }

      const user = await storage.getUserByEmail(email);
      
      // Always return success to prevent email enumeration
      if (!user) {
        // Log suspicious activity
        await AuthSecurity.logSecurityEvent({
          userId: null,
          eventType: 'suspicious_activity',
          eventData: JSON.stringify({ 
            action: 'password_reset_unknown_email', 
            email,
            reason: 'Email not found in system'
          }),
          ipAddress,
          userAgent,
          severity: 'warning',
        });
        
        return { 
          success: true, 
          message: 'If an account with that email exists, a password reset link has been sent.' 
        };
      }

      // Generate secure reset token
      const token = AuthSecurity.generateSecureToken();
      const expiresAt = new Date(Date.now() + this.RESET_TOKEN_EXPIRY);

      // Store reset token
      await storage.createPasswordResetToken({
        userId: user.id,
        token,
        expiresAt,
        ipAddress,
        userAgent,
      });

      // Log password reset request
      await AuthSecurity.logSecurityEvent({
        userId: user.id,
        eventType: 'password_reset_requested',
        eventData: JSON.stringify({ email, ipAddress }),
        ipAddress,
        userAgent,
        severity: 'info',
      });

      // Send the reset link. The raw token is only ever transmitted here (never
      // logged or stored) — the database holds only its hash.
      const baseUrl = process.env.APP_URL || process.env.BASE_URL || 'https://athletemetrics.app';
      const resetLink = `${baseUrl}/reset-password?token=${token}`;
      const recipient = user.emails?.[0];
      if (recipient) {
        await emailService.sendPasswordReset(recipient, {
          userName: user.firstName || 'there',
          resetLink,
        });
      }

      return {
        success: true, 
        message: 'If an account with that email exists, a password reset link has been sent.' 
      };
    } catch (error) {
      console.error('Password reset request error:', error);
      return { success: false, message: 'Failed to process password reset request' };
    }
  }

  /**
   * Validate password reset token
   */
  static async validateResetToken(token: string): Promise<{
    valid: boolean;
    userId?: string;
    expired?: boolean;
    used?: boolean;
  }> {
    try {
      const resetToken = await storage.findPasswordResetToken(token);
      
      if (!resetToken) {
        return { valid: false };
      }

      if (resetToken.isUsed === true) {
        return { valid: false, used: true };
      }

      if (new Date() > new Date(resetToken.expiresAt)) {
        return { valid: false, expired: true };
      }

      return { valid: true, userId: resetToken.userId };
    } catch (error) {
      console.error('Token validation error:', error);
      return { valid: false };
    }
  }

  /**
   * Complete password reset
   */
  static async resetPassword(
    token: string, 
    newPassword: string,
    ipAddress: string,
    userAgent?: string
  ): Promise<{ success: boolean; message: string }> {
    try {
      // Validate token
      const tokenValidation = await this.validateResetToken(token);
      if (!tokenValidation.valid) {
        let message = 'Invalid or expired reset token';
        if (tokenValidation.expired) message = 'Reset token has expired. Please request a new one.';
        if (tokenValidation.used) message = 'Reset token has already been used.';
        
        return { success: false, message };
      }

      // Validate new password
      const passwordValidation = passwordSchema.safeParse(newPassword);
      if (!passwordValidation.success) {
        const errors = passwordValidation.error.issues.map(e => e.message).join(', ');
        return { success: false, message: `Password validation failed: ${errors}` };
      }

      const userId = tokenValidation.userId!;

      // Hash new password
      const hashedPassword = await bcrypt.hash(newPassword, BCRYPT_SALT_ROUNDS);
      
      // Update password and mark token as used
      await storage.updateUserPassword(userId, hashedPassword);
      await storage.markPasswordResetTokenUsed(token);
      
      // Update password changed timestamp
      await storage.updatePasswordChangedAt(userId);

      // A reset proves control of the account: clear any active login lock
      await storage.resetLoginAttempts(userId);
      
      // Revoke all existing sessions for security
      await AuthSecurity.revokeAllSessions(userId);
      
      // Log successful password reset
      await AuthSecurity.logSecurityEvent({
        userId,
        eventType: 'password_reset_completed',
        eventData: JSON.stringify({ ipAddress, method: 'reset_token' }),
        ipAddress,
        userAgent,
        severity: 'info',
      });

      return { success: true, message: 'Password has been reset successfully. Please log in with your new password.' };
    } catch (error) {
      console.error('Password reset error:', error);
      return { success: false, message: 'Failed to reset password' };
    }
  }

  /**
   * Request email verification
   */
  static async requestEmailVerification(
    userId: string,
    email: string,
    ipAddress: string,
    userAgent?: string
  ): Promise<{ success: boolean; message: string }> {
    try {
      // Store verification token (returns token and expiresAt)
      const { token, expiresAt } = await storage.createEmailVerificationToken(userId, email);

      // Log verification request
      await AuthSecurity.logSecurityEvent({
        userId,
        eventType: 'login_success', // We'll extend this for email verification
        eventData: JSON.stringify({ 
          action: 'email_verification_requested',
          email,
          ipAddress 
        }),
        ipAddress,
        userAgent,
        severity: 'info',
      });

      // Send the verification link. The raw token is only ever transmitted here
      // (never logged) — the database holds only its hash.
      const user = await storage.getUser(userId);
      const baseUrl = process.env.APP_URL || process.env.BASE_URL || 'https://athletemetrics.app';
      const verificationLink = `${baseUrl}/verify-email?token=${token}`;
      await emailService.sendEmailVerification(email, {
        userName: user?.firstName || 'there',
        verificationLink,
        accountName: user?.username,
      });

      return {
        success: true,
        message: 'Verification email sent. Please check your inbox.'
      };
    } catch (error) {
      console.error('Email verification request error:', error);
      return { success: false, message: 'Failed to send verification email' };
    }
  }

  /**
   * Verify email address
   * @param signedInUserId - user of the session redeeming the token. Only the token's own user signed in turns
   *   the verification into proof of mailbox control for cross-organization identity links.
   */
  static async verifyEmail(
    token: string,
    ipAddress: string,
    userAgent?: string,
    signedInUserId?: string
  ): Promise<{ success: boolean; message: string; signInToRestoreLinks?: boolean }> {
    try {
      const result = await storage.verifyEmailToken(token, signedInUserId);

      if (!result.success) {
        return { success: false, message: 'Invalid or expired verification token' };
      }

      const { userId, email } = result;

      if (!userId || !email) {
        return { success: false, message: 'Invalid verification token' };
      }

      // Log successful verification
      await AuthSecurity.logSecurityEvent({
        userId,
        eventType: 'email_verified',
        eventData: JSON.stringify({
          email,
          ipAddress
        }),
        ipAddress,
        userAgent,
        severity: 'info',
      });

      // Trigger global athlete auto-linking
      // This creates or links to a global athlete identity based on the verified email
      let signInToRestoreLinks = false;
      try {
        await globalAthleteService.onEmailVerified(userId, email, result.identityProof === true);
        signInToRestoreLinks = !result.identityProof && await globalAthleteService.hasLinkAwaitingProof(userId);
        console.log(`Global athlete auto-linking completed for user ${userId} with email ${email}`);
      } catch (linkError) {
        // Log but don't fail verification if auto-linking fails
        console.error('Global athlete auto-linking error:', linkError);
      }

      // Approve this user's pending join requests to organizations that auto-approve.
      // The verification is already committed; if this fails the request stays pending
      // and a coach can still approve it, so never fail verification over it.
      try {
        const joined = await storage.approvePendingAutoJoinRequests(userId);
        if (joined > 0) {
          console.log(`Auto-joined user ${userId} to ${joined} organization(s) after email verification`);
        }
      } catch (joinError) {
        console.error('Auto-join after email verification failed:', joinError);
      }

      return { success: true, message: 'Email address verified successfully!', ...(signInToRestoreLinks ? { signInToRestoreLinks } : {}) };
    } catch (error) {
      console.error('Email verification error:', error);
      return { success: false, message: 'Failed to verify email address' };
    }
  }

  /**
   * Change password (authenticated user)
   */
  static async changePassword(
    userId: string,
    currentPassword: string,
    newPassword: string,
    ipAddress: string,
    userAgent?: string,
    exceptSid?: string
  ): Promise<{ success: boolean; message: string; code?: 'invalid' | 'internal' }> {
    try {
      // Get user
      const user = await storage.getUser(userId);
      if (!user) {
        return { success: false, message: 'User not found', code: 'invalid' };
      }

      // OAuth users may not have a password set
      if (!user.password) {
        return { success: false, message: 'Cannot change password for OAuth-only accounts. Please set a password first.', code: 'invalid' };
      }

      // Verify current password
      const isCurrentPasswordValid = await verifyUserPassword(currentPassword, user.password);
      if (!isCurrentPasswordValid) {
        // Log failed password change attempt
        await AuthSecurity.logSecurityEvent({
          userId,
          eventType: 'login_failed',
          eventData: JSON.stringify({ 
            action: 'password_change_failed',
            reason: 'incorrect_current_password',
            ipAddress 
          }),
          ipAddress,
          userAgent,
          severity: 'warning',
        });
        
        return { success: false, message: 'Current password is incorrect', code: 'invalid' };
      }

      // Validate new password
      const passwordValidation = passwordSchema.safeParse(newPassword);
      if (!passwordValidation.success) {
        const errors = passwordValidation.error.issues.map(e => e.message).join(', ');
        return { success: false, message: `Password validation failed: ${errors}`, code: 'invalid' };
      }

      // Check if new password is the same as current
      const isSamePassword = await bcrypt.compare(newPassword, user.password);
      if (isSamePassword) {
        return { success: false, message: 'New password must be different from current password', code: 'invalid' };
      }

      // Hash and update password
      const hashedPassword = await bcrypt.hash(newPassword, BCRYPT_SALT_ROUNDS);
      // Also signs out every other session; the one that changed the password (exceptSid) stays
      await storage.changeUserPassword(userId, hashedPassword, { exceptSid });

      // Log successful password change
      await AuthSecurity.logSecurityEvent({
        userId,
        eventType: 'password_changed',
        eventData: JSON.stringify({ ipAddress, method: 'user_initiated' }),
        ipAddress,
        userAgent,
        severity: 'info',
      });


      return { success: true, message: 'Password changed successfully' };
    } catch (error) {
      console.error('Password change error:', error);
      return { success: false, message: 'Failed to change password', code: 'internal' };
    }
  }

  /**
   * Generate temporary password for new users
   */
  static generateTemporaryPassword(length: number = 16): string {
    const charset = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789!@#$%^&*';
    let password = '';

    // Use cryptographically secure random instead of Math.random()
    for (let i = 0; i < length; i++) {
      password += charset.charAt(crypto.randomInt(0, charset.length));
    }

    // Ensure it meets requirements by adding required character types
    const requiredChars = [
      'ABCDEFGHJKLMNPQRSTUVWXYZ',     // Uppercase
      'abcdefghijkmnpqrstuvwxyz',     // Lowercase
      '23456789',                     // Numbers
      '!@#$%^&*'                      // Special characters
    ];

    // Replace first 4 characters with required types using crypto.randomInt()
    for (let i = 0; i < 4; i++) {
      const charSet = requiredChars[i];
      password = password.substring(0, i) +
                charSet.charAt(crypto.randomInt(0, charSet.length)) +
                password.substring(i + 1);
    }

    return password;
  }
}