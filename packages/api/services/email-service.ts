/**
 * Email Service
 * Handles all email sending operations using Resend
 */

import { Resend } from 'resend';
import { consentJoinEffect, type ConsentJoinRequest } from '@shared/coppa-utils';
import { appUrl } from '../utils/url-utils';

/**
 * HTML escape function to prevent XSS in email templates
 * Escapes characters that have special meaning in HTML
 */
function escapeHtml(unsafe: string | undefined | null): string {
  if (!unsafe) return '';
  return String(unsafe)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

/**
 * Sanitize URL to prevent javascript: protocol and other injection attacks
 * Only allows http:, https:, and mailto: protocols
 * For invitation links, validates the expected URL structure
 */
function sanitizeUrl(url: string | undefined | null, expectedType?: 'invitation' | 'verification' | 'password-reset'): string {
  if (!url) return '#';

  const urlString = String(url).trim();

  // Check for dangerous protocols (javascript:, data:, file:, etc.)
  const dangerousProtocols = /^(javascript|data|file|vbscript):/i;
  if (dangerousProtocols.test(urlString)) {
    console.error('⚠️ Dangerous URL protocol detected and blocked:', urlString);
    return '#';
  }

  // Only allow http:, https:, and mailto: protocols
  const allowedProtocols = /^(https?|mailto):/i;
  if (!allowedProtocols.test(urlString)) {
    // If no protocol, assume it's a relative URL - make it safe
    return '#';
  }

  // Additional validation for expected URL types
  if (expectedType) {
    const urlPatterns = {
      invitation: /^https?:\/\/[^\/]+\/accept-invitation\?token=.+$/,
      verification: /^https?:\/\/[^\/]+\/verify-email\?token=.+$/,
      'password-reset': /^https?:\/\/[^\/]+\/reset-password\?token=.+$/
    };

    const pattern = urlPatterns[expectedType];
    if (pattern && !pattern.test(urlString)) {
      console.warn(`⚠️ URL does not match expected ${expectedType} format:`, urlString.substring(0, 50));
      // Still allow it through since the token validation happens elsewhere
      // This is defense-in-depth, not a hard security boundary
    }
  }

  return urlString;
}

/**
 * Validate email address format and check for header injection attempts
 * RFC 5322 simplified validation with newline protection
 * @param email - Email address to validate
 * @returns true if email is valid and safe
 */
function isValidEmail(email: string): boolean {
  if (!email || typeof email !== 'string') return false;

  // Check for header injection characters (newlines, carriage returns)
  if (email.includes('\n') || email.includes('\r')) {
    console.error('⚠️ Blocked email header injection attempt:', email.substring(0, 50));
    return false;
  }

  // RFC 5322 simplified validation - basic format check
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!emailRegex.test(email)) {
    console.warn('⚠️ Invalid email format:', email.substring(0, 50));
    return false;
  }

  // Additional length check (prevent extremely long emails that could cause issues)
  if (email.length > 254) {
    console.warn('⚠️ Email exceeds maximum length (254 chars):', email.length);
    return false;
  }

  return true;
}

// Resend client is initialized in the EmailService class

interface EmailOptions {
  to: string;
  subject: string;
  html: string;
  text?: string;
  /** The provider sends one email per key within 24 hours, however often it is asked */
  idempotencyKey?: string;
  /** The sender's name, in place of the default one */
  organizationName?: string;
  replyTo?: string;
}

export interface SessionEmailContent {
  /** The email is sent in its name */
  organizationName: string;
  replyTo?: string;
  subject: string;
  lines: Array<string | { label: string; url: string }>;
}

interface InvitationEmailData {
  recipientName: string;
  inviterName: string;
  organizationName: string;
  invitationLink: string;
  expiryDays: number;
  role?: string;
}

interface WelcomeEmailData {
  userName: string;
  organizationName: string;
  role: string;
}

interface EmailVerificationData {
  userName: string;
  verificationLink: string;
  /** Username of the account the link verifies, shown so the reader can check it is theirs */
  accountName?: string;
}

interface PasswordResetData {
  userName: string;
  resetLink: string;
}

interface WellnessRequestEmailData {
  athleteName: string;
  coachName: string;
  organizationName: string;
  magicLink: string;
  expiryDays: number;
  templateName: string;
  estimatedMinutes: number;
}

interface WellnessReminderEmailData {
  athleteName: string;
  coachName: string;
  organizationName: string;
  magicLink: string;
  hoursUntilExpiry: number;
  templateName: string;
}

interface WellnessAlertEmailData {
  coachName: string;
  athleteName: string;
  alertType: string;
  summary: string;
  viewLink: string;
}

interface AccountLinkedNotificationData {
  email: string;
  userName: string;
  globalAthleteName: string;
  linkedOrganizations: string[];
}

interface ClaimVerificationEmailData {
  email: string;
  userName: string;
  verificationLink: string;
}

interface EventInvitationEmailData {
  to: string;
  recipientName?: string;
  eventName: string;
  eventDate: Date;
  eventLocation?: string;
  inviterName: string;
  organizationName?: string;
  acceptUrl: string;
  expiresAt: Date;
}

interface NewMeasurementEmailData {
  athleteName: string;
  submitterName: string;
  metricLabel: string;
  value: string;
  units: string;
  date: string;
}

interface ReportSharedEmailData {
  athleteName: string;
  coachName: string;
  organizationName: string;
  reportName: string;
  message?: string;
  viewUrl: string;
}

export class EmailService {
  private resend: Resend | null = null;
  private fromEmail: string;
  private fromName: string;
  private enabled: boolean;

  constructor() {
    this.fromEmail = process.env.EMAIL_FROM_ADDRESS || 'team@athletemetrics.io';
    this.fromName = process.env.EMAIL_FROM_NAME || 'AthleteMetrics';
    this.enabled = !!process.env.RESEND_API_KEY;

    if (this.enabled) {
      this.resend = new Resend(process.env.RESEND_API_KEY);
    } else {
      console.warn('⚠️ Resend API key not configured. Email sending is disabled.');
    }
  }

  /** The name of an organization is user input: nothing that means something in a mail header stays in it */
  private fromHeader(organizationName = ''): string {
    const name = [...organizationName.replace(/[\p{C}"<>,;:@\\]|=\?|\?=/gu, ' ').replace(/\s+/g, ' ').trim()].slice(0, 100).join('').trim();
    return `${name ? `"${name} via AthleteMetrics"` : this.fromName} <${this.fromEmail}>`;
  }

  /**
   * Send a raw email
   */
  private async sendEmail(options: EmailOptions): Promise<boolean> {
    // A session email is about a child: log only its id, and no provider message, which can hold the address
    const { idempotencyKey } = options;
    const label = idempotencyKey ? `session email ${idempotencyKey}` : `email to ${options.to} (subject: "${options.subject}")`;
    const loggable = (error: unknown) => (idempotencyKey ? (error as { name?: string } | null)?.name : error);

    // Validate email address to prevent header injection
    if (!isValidEmail(options.to)) {
      console.error(`❌ Rejected invalid email address: ${idempotencyKey ? label : options.to.substring(0, 50)}`);
      return false;
    }

    if (options.replyTo && !isValidEmail(options.replyTo)) {
      console.error(`❌ Rejected invalid reply address: ${label}`);
      return false;
    }

    if (!this.enabled || !this.resend) {
      console.log('📧 Email sending disabled (no API key). Would have sent:', idempotencyKey ? label : {
        to: options.to,
        subject: options.subject
      });
      return false;
    }

    try {
      const { data, error } = await this.resend.emails.send({
        from: this.fromHeader(options.organizationName),
        to: options.to,
        ...(options.replyTo && { replyTo: options.replyTo }),
        subject: options.subject,
        html: options.html,
        text: options.text || this.stripHtml(options.html)
      }, ...(idempotencyKey ? [{ idempotencyKey }] : []));

      // An earlier try with this key arrived, although its answer was lost; the content has changed since
      if (error?.name === 'invalid_idempotent_request') return true;
      if (error) {
        console.error(`❌ Failed to send ${label} - Resend API error:`, loggable(error));
        return false;
      }

      console.log(`✅ ${idempotencyKey ? `Sent ${label} (` : `Email sent successfully to ${options.to} (subject: "${options.subject}", `}id: ${data?.id})`);
      return true;
    } catch (error) {
      console.error(`❌ Failed to send ${label} - exception:`, loggable(error));
      return false;
    }
  }

  /**
   * Strip HTML tags for plain text version
   */
  private stripHtml(html: string): string {
    return html
      .replace(/<[^>]*>/g, '')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .trim();
  }

  /**
   * Send invitation email
   */
  async sendInvitation(email: string, data: InvitationEmailData): Promise<boolean> {
    const html = this.generateInvitationTemplate(data);

    return this.sendEmail({
      to: email,
      subject: `You've been invited to join ${data.organizationName} on AthleteMetrics`,
      html
    });
  }

  /**
   * Send welcome email after successful signup
   */
  async sendWelcome(email: string, data: WelcomeEmailData): Promise<boolean> {
    const html = this.generateWelcomeTemplate(data);

    return this.sendEmail({
      to: email,
      subject: `Welcome to ${data.organizationName} on AthleteMetrics!`,
      html
    });
  }

  /**
   * Send email verification link
   */
  async sendEmailVerification(email: string, data: EmailVerificationData): Promise<boolean> {
    const html = this.generateVerificationTemplate(data);

    return this.sendEmail({
      to: email,
      subject: 'Verify your email address',
      html
    });
  }

  /**
   * Send password reset link
   */
  async sendPasswordReset(email: string, data: PasswordResetData): Promise<boolean> {
    const html = this.generatePasswordResetTemplate(data);

    return this.sendEmail({
      to: email,
      subject: 'Reset your AthleteMetrics password',
      html
    });
  }

  /**
   * Send OAuth account linking confirmation email
   */
  async sendAccountLinkingEmail(
    email: string,
    firstName: string,
    provider: 'google' | 'apple',
    token: string
  ): Promise<boolean> {
    const html = this.generateAccountLinkingTemplate({ email, firstName, provider, token });

    return this.sendEmail({
      to: email,
      subject: `Confirm ${provider === 'google' ? 'Google' : 'Apple'} Account Linking - AthleteMetrics`,
      html
    });
  }

  /**
   * Send wellness questionnaire request notification
   */
  async sendWellnessRequest(email: string, data: WellnessRequestEmailData): Promise<boolean> {
    const html = this.generateWellnessRequestTemplate(data);

    return this.sendEmail({
      to: email,
      subject: `${data.coachName} has sent you a wellness check from ${data.organizationName}`,
      html
    });
  }

  /**
   * Send wellness questionnaire reminder notification
   */
  async sendWellnessReminder(email: string, data: WellnessReminderEmailData): Promise<boolean> {
    const html = this.generateWellnessReminderTemplate(data);

    return this.sendEmail({
      to: email,
      subject: `Reminder: Complete your wellness check for ${data.organizationName}`,
      html
    });
  }

  /**
   * Send wellness alert notification to coaches
   */
  async sendWellnessAlert(email: string, data: WellnessAlertEmailData): Promise<boolean> {
    const html = this.generateWellnessAlertTemplate(data);

    return this.sendEmail({
      to: email,
      subject: `Wellness Alert: ${data.athleteName} - ${data.alertType}`,
      html
    });
  }

  /**
   * Send notification when user's account is auto-linked to a global athlete
   */
  async sendAccountLinkedNotification(data: AccountLinkedNotificationData): Promise<boolean> {
    const html = this.generateAccountLinkedTemplate(data);

    return this.sendEmail({
      to: data.email,
      subject: 'Your AthleteMetrics accounts have been linked',
      html
    });
  }

  /**
   * Send verification email for manual account claim
   */
  async sendClaimVerificationEmail(data: ClaimVerificationEmailData): Promise<boolean> {
    const html = this.generateClaimVerificationTemplate(data);

    return this.sendEmail({
      to: data.email,
      subject: 'Verify your email to link your AthleteMetrics account',
      html
    });
  }

  /**
   * Send report shared notification email
   */
  async sendReportSharedNotification(email: string, data: ReportSharedEmailData): Promise<boolean> {
    const html = this.generateReportSharedTemplate(data);

    return this.sendEmail({
      to: email,
      subject: `New Performance Report from ${data.coachName}`,
      html
    });
  }

  /**
   * Send form review notification email. Deliberately carries no title, summary, cue or names:
   * an inbox is not the place for a child's details.
   */
  async sendFormReviewNotification(email: string, data: { viewUrl: string }): Promise<boolean> {
    const url = escapeHtml(sanitizeUrl(data.viewUrl));
    const html = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>New form review</title></head>
<body style="margin: 0; padding: 40px 20px; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; background-color: #f5f5f5;">
  <div style="max-width: 560px; margin: 0 auto; background: #ffffff; border-radius: 8px; padding: 32px;">
    <h1 style="margin: 0 0 16px; color: #1a202c; font-size: 22px;">New form review</h1>
    <p style="margin: 0 0 24px; color: #4a5568; font-size: 16px; line-height: 1.6;">Your coach posted a form review. Sign in to watch it.</p>
    <a href="${url}" style="display: inline-block; padding: 12px 24px; background: #2563eb; color: #ffffff; text-decoration: none; border-radius: 6px;">View form review</a>
  </div>
</body></html>`;

    return this.sendEmail({ to: email, subject: 'New form review', html });
  }

  /**
   * Session schedule emails (AM-FEAT-038): plain text lines and links, escaped here. False when it was not accepted;
   * trying again with the same key never sends it twice.
   */
  async sendSessionEmail(email: string, { subject, lines, organizationName, replyTo }: SessionEmailContent, idempotencyKey: string): Promise<boolean> {
    const body = lines.map((line) => typeof line === 'string'
      ? `<p style="margin: 0 0 12px; color: #1a202c; font-size: 16px; line-height: 1.5;">${escapeHtml(line)}</p>`
      : `<p style="margin: 0 0 16px;"><a href="${escapeHtml(sanitizeUrl(line.url))}" style="color: #2563eb; font-size: 16px; line-height: 1.5;">${escapeHtml(line.label)}</a></p>`);
    const html = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>${escapeHtml(subject)}</title></head>
<body style="margin: 0; padding: 40px 20px; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; background-color: #f5f5f5;">
  <div style="max-width: 560px; margin: 0 auto; background: #ffffff; border-radius: 8px; padding: 32px;">
    ${body.join('\n    ')}
  </div>
</body></html>`;
    const text = lines.map((line) => typeof line === 'string' ? line : `${line.label}: ${sanitizeUrl(line.url)}`).join('\n\n');

    return this.sendEmail({ to: email, subject, html, text, idempotencyKey, organizationName, replyTo });
  }

  /**
   * Tell a user an API token was created on their account (AM-FEAT-036): the one signal that a token they did not
   * make exists. Never contains the token.
   */
  async sendApiTokenCreated(email: string, data: { tokenName: string; scope: string; expiresAt: Date }): Promise<boolean> {
    const name = escapeHtml(data.tokenName);
    const access = data.scope === 'read_write' ? 'read and write measurements' : 'read data';
    const html = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>New API token</title></head>
<body style="margin: 0; padding: 40px 20px; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; background-color: #f5f5f5;">
  <div style="max-width: 560px; margin: 0 auto; background: #ffffff; border-radius: 8px; padding: 32px;">
    <h1 style="margin: 0 0 16px; color: #1a202c; font-size: 22px;">New API token</h1>
    <p style="margin: 0 0 16px; color: #4a5568; font-size: 16px; line-height: 1.6;">An API token named "${name}" was created on your AthleteMetrics account. It can ${access} and expires on ${escapeHtml(data.expiresAt.toISOString().slice(0, 10))}.</p>
    <p style="margin: 0; color: #4a5568; font-size: 16px; line-height: 1.6;">If this was not you, sign in, revoke the token in Account Settings and change your password.</p>
  </div>
</body></html>`;

    return this.sendEmail({ to: email, subject: 'New API token on your account', html });
  }

  /**
   * Send event invitation email
   */
  async sendEventInvitation(data: EventInvitationEmailData): Promise<boolean> {
    const html = this.generateEventInvitationTemplate(data);

    const orgPart = data.organizationName ? ` from ${data.organizationName}` : '';

    return this.sendEmail({
      to: data.to,
      subject: `You've been invited to ${data.eventName}${orgPart}`,
      html
    });
  }

  /**
   * Send new measurement notification email
   */
  async sendNewMeasurementNotification(email: string, data: NewMeasurementEmailData): Promise<boolean> {
    const html = this.generateNewMeasurementTemplate(data);

    return this.sendEmail({
      to: email,
      subject: `New measurement recorded: ${data.metricLabel}`,
      html
    });
  }

  /**
   * Generate new measurement notification template
   */
  private generateNewMeasurementTemplate(data: NewMeasurementEmailData): string {
    try {
      return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>New Measurement Recorded</title>
</head>
<body style="margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; background-color: #f5f5f5;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color: #f5f5f5; padding: 40px 20px;">
    <tr>
      <td align="center">
        <table width="600" cellpadding="0" cellspacing="0" style="background-color: #ffffff; border-radius: 8px; box-shadow: 0 2px 4px rgba(0,0,0,0.1);">
          <!-- Header -->
          <tr>
            <td style="padding: 40px 40px 20px; text-align: center; background: linear-gradient(135deg, #3b82f6 0%, #2563eb 100%); border-radius: 8px 8px 0 0;">
              <h1 style="margin: 0; color: #ffffff; font-size: 28px; font-weight: 600;">New Measurement Recorded</h1>
            </td>
          </tr>

          <!-- Content -->
          <tr>
            <td style="padding: 40px;">
              <p style="margin: 0 0 16px; color: #4a5568; font-size: 16px; line-height: 1.6;">
                Hi ${escapeHtml(data.athleteName)},
              </p>

              <p style="margin: 0 0 24px; color: #4a5568; font-size: 16px; line-height: 1.6;">
                <strong>${escapeHtml(data.submitterName)}</strong> has recorded a new measurement for you.
              </p>

              <!-- Measurement Details Box -->
              <table width="100%" cellpadding="0" cellspacing="0" style="margin: 0 0 24px; background: linear-gradient(135deg, #eff6ff 0%, #dbeafe 100%); border-left: 4px solid #3b82f6; border-radius: 4px;">
                <tr>
                  <td style="padding: 20px;">
                    <p style="margin: 0 0 8px; color: #1e40af; font-size: 18px; font-weight: 600;">
                      ${escapeHtml(data.metricLabel)}
                    </p>
                    <p style="margin: 0 0 8px; color: #1e3a8a; font-size: 24px; font-weight: 700;">
                      ${escapeHtml(data.value)} ${escapeHtml(data.units)}
                    </p>
                    <p style="margin: 0; color: #3b82f6; font-size: 14px;">
                      Recorded on ${escapeHtml(data.date)} by ${escapeHtml(data.submitterName)}
                    </p>
                  </td>
                </tr>
              </table>

              <!-- CTA Button -->
              <table width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td align="center">
                    <a href="${sanitizeUrl(`${appUrl()}/my-measurements`)}" style="display: inline-block; padding: 14px 32px; background: linear-gradient(135deg, #3b82f6 0%, #2563eb 100%); color: #ffffff; text-decoration: none; border-radius: 6px; font-weight: 600; font-size: 16px;">
                      View Your Measurements
                    </a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="padding: 20px 40px; background-color: #f7fafc; border-radius: 0 0 8px 8px; text-align: center;">
              <p style="margin: 0; color: #a0aec0; font-size: 12px;">
                AthleteMetrics - Athletic Performance Tracking
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
      `.trim();
    } catch (error) {
      console.error('Failed to generate new measurement email template:', error);
      throw new Error('Failed to generate email template');
    }
  }

  /**
   * Generate invitation email template
   */
  private generateInvitationTemplate(data: InvitationEmailData): string {
    try {
      // Generate the invitation URL once to ensure consistency between button and display text
      // Sanitize URL to prevent XSS and injection attacks
      const invitationUrl = sanitizeUrl(data.invitationLink, 'invitation');

      return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Invitation to AthleteMetrics</title>
</head>
<body style="margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; background-color: #f5f5f5;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color: #f5f5f5; padding: 40px 20px;">
    <tr>
      <td align="center">
        <table width="600" cellpadding="0" cellspacing="0" style="background-color: #ffffff; border-radius: 8px; box-shadow: 0 2px 4px rgba(0,0,0,0.1);">
          <!-- Header -->
          <tr>
            <td style="padding: 40px 40px 20px; text-align: center; background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); border-radius: 8px 8px 0 0;">
              <h1 style="margin: 0; color: #ffffff; font-size: 28px; font-weight: 600;">AthleteMetrics</h1>
            </td>
          </tr>

          <!-- Content -->
          <tr>
            <td style="padding: 40px;">
              <h2 style="margin: 0 0 20px; color: #1a202c; font-size: 24px; font-weight: 600;">
                You've been invited!
              </h2>

              <p style="margin: 0 0 16px; color: #4a5568; font-size: 16px; line-height: 1.6;">
                Hi ${escapeHtml(data.recipientName)},
              </p>

              <p style="margin: 0 0 16px; color: #4a5568; font-size: 16px; line-height: 1.6;">
                <strong>${escapeHtml(data.inviterName)}</strong> has invited you to join <strong>${escapeHtml(data.organizationName)}</strong> on AthleteMetrics${data.role ? ` as a <strong>${escapeHtml(data.role)}</strong>` : ''}.
              </p>

              <p style="margin: 0 0 32px; color: #4a5568; font-size: 16px; line-height: 1.6;">
                AthleteMetrics helps track and analyze athletic performance data, providing valuable insights for coaches and athletes.
              </p>

              <!-- CTA Button -->
              <table width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td align="center">
                    <a href="${invitationUrl}" style="display: inline-block; padding: 14px 32px; background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); color: #ffffff; text-decoration: none; border-radius: 6px; font-weight: 600; font-size: 16px;">
                      Accept Invitation
                    </a>
                  </td>
                </tr>
              </table>

              <p style="margin: 32px 0 16px; color: #718096; font-size: 14px; line-height: 1.6;">
                Or copy and paste this link into your browser:
              </p>

              <p style="margin: 0 0 24px; color: #667eea; font-size: 14px; word-break: break-all;">
                ${invitationUrl}
              </p>

              <p style="margin: 0; color: #a0aec0; font-size: 12px; line-height: 1.6;">
                This invitation will expire in ${data.expiryDays} days.
              </p>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="padding: 20px 40px; background-color: #f7fafc; border-radius: 0 0 8px 8px; text-align: center;">
              <p style="margin: 0; color: #a0aec0; font-size: 12px;">
                This email was sent by AthleteMetrics. If you weren't expecting this invitation, you can safely ignore this email.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
      `.trim();
    } catch (error) {
      console.error('Failed to generate invitation email template:', error);
      throw new Error('Failed to generate email template');
    }
  }

  /**
   * Generate welcome email template
   */
  private generateWelcomeTemplate(data: WelcomeEmailData): string {
    try {
      return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Welcome to AthleteMetrics</title>
</head>
<body style="margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; background-color: #f5f5f5;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color: #f5f5f5; padding: 40px 20px;">
    <tr>
      <td align="center">
        <table width="600" cellpadding="0" cellspacing="0" style="background-color: #ffffff; border-radius: 8px; box-shadow: 0 2px 4px rgba(0,0,0,0.1);">
          <tr>
            <td style="padding: 40px 40px 20px; text-align: center; background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); border-radius: 8px 8px 0 0;">
              <h1 style="margin: 0; color: #ffffff; font-size: 28px; font-weight: 600;">Welcome to AthleteMetrics!</h1>
            </td>
          </tr>

          <tr>
            <td style="padding: 40px;">
              <p style="margin: 0 0 16px; color: #4a5568; font-size: 16px; line-height: 1.6;">
                Hi ${escapeHtml(data.userName)},
              </p>

              <p style="margin: 0 0 16px; color: #4a5568; font-size: 16px; line-height: 1.6;">
                Welcome to <strong>${escapeHtml(data.organizationName)}</strong> on AthleteMetrics! Your account has been successfully created.
              </p>

              <p style="margin: 0 0 24px; color: #4a5568; font-size: 16px; line-height: 1.6;">
                You can now start tracking and analyzing performance data. Your role is: <strong>${escapeHtml(data.role)}</strong>.
              </p>

              <p style="margin: 0; color: #718096; font-size: 14px; line-height: 1.6;">
                If you have any questions, don't hesitate to reach out to your organization administrator.
              </p>
            </td>
          </tr>

          <tr>
            <td style="padding: 20px 40px; background-color: #f7fafc; border-radius: 0 0 8px 8px; text-align: center;">
              <p style="margin: 0; color: #a0aec0; font-size: 12px;">
                AthleteMetrics - Athletic Performance Tracking
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
      `.trim();
    } catch (error) {
      console.error('Failed to generate welcome email template:', error);
      throw new Error('Failed to generate email template');
    }
  }

  /**
   * Generate email verification template
   */
  private generateVerificationTemplate(data: EmailVerificationData): string {
    try {
      return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Verify Your Email</title>
</head>
<body style="margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; background-color: #f5f5f5;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color: #f5f5f5; padding: 40px 20px;">
    <tr>
      <td align="center">
        <table width="600" cellpadding="0" cellspacing="0" style="background-color: #ffffff; border-radius: 8px; box-shadow: 0 2px 4px rgba(0,0,0,0.1);">
          <tr>
            <td style="padding: 40px 40px 20px; text-align: center; background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); border-radius: 8px 8px 0 0;">
              <h1 style="margin: 0; color: #ffffff; font-size: 28px; font-weight: 600;">Verify Your Email</h1>
            </td>
          </tr>

          <tr>
            <td style="padding: 40px;">
              <p style="margin: 0 0 16px; color: #4a5568; font-size: 16px; line-height: 1.6;">
                Hi ${escapeHtml(data.userName)},
              </p>

              <p style="margin: 0 0 32px; color: #4a5568; font-size: 16px; line-height: 1.6;">
                Please verify your email address by clicking the button below:
              </p>
              ${data.accountName ? `<p style="margin: -16px 0 32px; color: #4a5568; font-size: 14px; line-height: 1.6;">
                This link is for the AthleteMetrics account <strong>${escapeHtml(data.accountName)}</strong>. If that is not your account, ignore this email.
              </p>` : ''}

              <table width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td align="center">
                    <a href="${sanitizeUrl(data.verificationLink, 'verification')}" style="display: inline-block; padding: 14px 32px; background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); color: #ffffff; text-decoration: none; border-radius: 6px; font-weight: 600; font-size: 16px;">
                      Verify Email
                    </a>
                  </td>
                </tr>
              </table>

              <p style="margin: 32px 0 16px; color: #718096; font-size: 14px; line-height: 1.6;">
                Or copy and paste this link into your browser:
              </p>

              <p style="margin: 0 0 24px; color: #667eea; font-size: 14px; word-break: break-all;">
                ${escapeHtml(sanitizeUrl(data.verificationLink, 'verification'))}
              </p>

              <p style="margin: 0; color: #a0aec0; font-size: 12px; line-height: 1.6;">
                This verification link will expire in 24 hours.
              </p>
            </td>
          </tr>

          <tr>
            <td style="padding: 20px 40px; background-color: #f7fafc; border-radius: 0 0 8px 8px; text-align: center;">
              <p style="margin: 0; color: #a0aec0; font-size: 12px;">
                If you didn't create an account, you can safely ignore this email.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
      `.trim();
    } catch (error) {
      console.error('Failed to generate verification email template:', error);
      throw new Error('Failed to generate email template');
    }
  }

  /**
   * Generate password reset template
   */
  private generatePasswordResetTemplate(data: PasswordResetData): string {
    try {
      return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Reset Your Password</title>
</head>
<body style="margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; background-color: #f5f5f5;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color: #f5f5f5; padding: 40px 20px;">
    <tr>
      <td align="center">
        <table width="600" cellpadding="0" cellspacing="0" style="background-color: #ffffff; border-radius: 8px; box-shadow: 0 2px 4px rgba(0,0,0,0.1);">
          <tr>
            <td style="padding: 40px 40px 20px; text-align: center; background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); border-radius: 8px 8px 0 0;">
              <h1 style="margin: 0; color: #ffffff; font-size: 28px; font-weight: 600;">Reset Your Password</h1>
            </td>
          </tr>

          <tr>
            <td style="padding: 40px;">
              <p style="margin: 0 0 16px; color: #4a5568; font-size: 16px; line-height: 1.6;">
                Hi ${escapeHtml(data.userName)},
              </p>

              <p style="margin: 0 0 32px; color: #4a5568; font-size: 16px; line-height: 1.6;">
                We received a request to reset your password. Click the button below to create a new password:
              </p>

              <table width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td align="center">
                    <a href="${sanitizeUrl(data.resetLink, 'password-reset')}" style="display: inline-block; padding: 14px 32px; background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); color: #ffffff; text-decoration: none; border-radius: 6px; font-weight: 600; font-size: 16px;">
                      Reset Password
                    </a>
                  </td>
                </tr>
              </table>

              <p style="margin: 32px 0 16px; color: #718096; font-size: 14px; line-height: 1.6;">
                Or copy and paste this link into your browser:
              </p>

              <p style="margin: 0 0 24px; color: #667eea; font-size: 14px; word-break: break-all;">
                ${escapeHtml(sanitizeUrl(data.resetLink, 'password-reset'))}
              </p>

              <p style="margin: 0; color: #a0aec0; font-size: 12px; line-height: 1.6;">
                This link will expire in 1 hour. If you didn't request a password reset, please ignore this email.
              </p>
            </td>
          </tr>

          <tr>
            <td style="padding: 20px 40px; background-color: #f7fafc; border-radius: 0 0 8px 8px; text-align: center;">
              <p style="margin: 0; color: #a0aec0; font-size: 12px;">
                AthleteMetrics - Athletic Performance Tracking
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
      `.trim();
    } catch (error) {
      console.error('Failed to generate password reset email template:', error);
      throw new Error('Failed to generate email template');
    }
  }

  /**
   * Generate OAuth account linking confirmation template
   */
  private generateAccountLinkingTemplate(data: { email: string, firstName: string, provider: 'google' | 'apple', token: string }): string {
    try {
      const providerName = data.provider === 'google' ? 'Google' : 'Apple';
      const linkUrl = `${appUrl()}/api/auth/link-account/${data.token}`;
      const sanitizedLinkUrl = sanitizeUrl(linkUrl);

      return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Confirm ${providerName} Account Linking</title>
</head>
<body style="margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; background-color: #f5f5f5;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color: #f5f5f5; padding: 40px 20px;">
    <tr>
      <td align="center">
        <table width="600" cellpadding="0" cellspacing="0" style="background-color: #ffffff; border-radius: 8px; box-shadow: 0 2px 4px rgba(0,0,0,0.1);">
          <tr>
            <td style="padding: 40px 40px 20px; text-align: center; background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); border-radius: 8px 8px 0 0;">
              <h1 style="margin: 0; color: #ffffff; font-size: 28px; font-weight: 600;">Confirm ${providerName} Account Linking</h1>
            </td>
          </tr>

          <tr>
            <td style="padding: 40px;">
              <p style="margin: 0 0 16px; color: #4a5568; font-size: 16px; line-height: 1.6;">
                Hi ${escapeHtml(data.firstName)},
              </p>

              <p style="margin: 0 0 16px; color: #4a5568; font-size: 16px; line-height: 1.6;">
                Someone tried to sign in to your AthleteMetrics account using ${providerName}.
              </p>

              <p style="margin: 0 0 32px; color: #4a5568; font-size: 16px; line-height: 1.6;">
                To link your ${providerName} account and enable social sign-in, please click the button below:
              </p>

              <table width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td align="center">
                    <a href="${sanitizedLinkUrl}" style="display: inline-block; padding: 14px 32px; background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); color: #ffffff; text-decoration: none; border-radius: 6px; font-weight: 600; font-size: 16px;">
                      Confirm Account Linking
                    </a>
                  </td>
                </tr>
              </table>

              <p style="margin: 32px 0 16px; color: #718096; font-size: 14px; line-height: 1.6;">
                Or copy and paste this link into your browser:
              </p>

              <p style="margin: 0 0 24px; color: #667eea; font-size: 14px; word-break: break-all;">
                ${escapeHtml(sanitizedLinkUrl)}
              </p>

              <p style="margin: 0 0 16px; color: #a0aec0; font-size: 12px; line-height: 1.6;">
                This link will expire in 1 hour.
              </p>

              <p style="margin: 0; color: #a0aec0; font-size: 12px; line-height: 1.6;">
                If you didn't request this, please ignore this email and consider changing your password.
              </p>
            </td>
          </tr>

          <tr>
            <td style="padding: 20px 40px; background-color: #f7fafc; border-radius: 0 0 8px 8px; text-align: center;">
              <p style="margin: 0; color: #a0aec0; font-size: 12px;">
                AthleteMetrics - Athletic Performance Tracking
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
      `.trim();
    } catch (error) {
      console.error('Failed to generate account linking email template:', error);
      throw new Error('Failed to generate email template');
    }
  }

  /**
   * Generate wellness request email template
   */
  private generateWellnessRequestTemplate(data: WellnessRequestEmailData): string {
    try {
      const sanitizedMagicLink = sanitizeUrl(data.magicLink);

      return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Wellness Check Request</title>
</head>
<body style="margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; background-color: #f5f5f5;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color: #f5f5f5; padding: 40px 20px;">
    <tr>
      <td align="center">
        <table width="600" cellpadding="0" cellspacing="0" style="background-color: #ffffff; border-radius: 8px; box-shadow: 0 2px 4px rgba(0,0,0,0.1);">
          <!-- Header -->
          <tr>
            <td style="padding: 40px 40px 20px; text-align: center; background: linear-gradient(135deg, #10b981 0%, #059669 100%); border-radius: 8px 8px 0 0;">
              <h1 style="margin: 0; color: #ffffff; font-size: 28px; font-weight: 600;">Wellness Check</h1>
            </td>
          </tr>

          <!-- Content -->
          <tr>
            <td style="padding: 40px;">
              <h2 style="margin: 0 0 20px; color: #1a202c; font-size: 22px; font-weight: 600;">
                How are you feeling today?
              </h2>

              <p style="margin: 0 0 16px; color: #4a5568; font-size: 16px; line-height: 1.6;">
                Hi ${escapeHtml(data.athleteName)},
              </p>

              <p style="margin: 0 0 16px; color: #4a5568; font-size: 16px; line-height: 1.6;">
                <strong>${escapeHtml(data.coachName)}</strong> from <strong>${escapeHtml(data.organizationName)}</strong> has sent you a wellness questionnaire: <strong>${escapeHtml(data.templateName)}</strong>.
              </p>

              <p style="margin: 0 0 24px; color: #4a5568; font-size: 16px; line-height: 1.6;">
                Your feedback helps us understand how you're doing and provide better support. This should take about <strong>${data.estimatedMinutes} minutes</strong> to complete.
              </p>

              <!-- CTA Button -->
              <table width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td align="center">
                    <a href="${sanitizedMagicLink}" style="display: inline-block; padding: 14px 32px; background: linear-gradient(135deg, #10b981 0%, #059669 100%); color: #ffffff; text-decoration: none; border-radius: 6px; font-weight: 600; font-size: 16px;">
                      Complete Wellness Check
                    </a>
                  </td>
                </tr>
              </table>

              <p style="margin: 32px 0 16px; color: #718096; font-size: 14px; line-height: 1.6;">
                Or copy and paste this link into your browser:
              </p>

              <p style="margin: 0 0 24px; color: #10b981; font-size: 14px; word-break: break-all;">
                ${escapeHtml(data.magicLink)}
              </p>

              <p style="margin: 0; color: #a0aec0; font-size: 12px; line-height: 1.6;">
                This link will expire in ${data.expiryDays} days. Your responses are confidential and help us support your well-being.
              </p>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="padding: 20px 40px; background-color: #f7fafc; border-radius: 0 0 8px 8px; text-align: center;">
              <p style="margin: 0; color: #a0aec0; font-size: 12px;">
                This email was sent by ${escapeHtml(data.organizationName)} via AthleteMetrics.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
      `.trim();
    } catch (error) {
      console.error('Failed to generate wellness request email template:', error);
      throw new Error('Failed to generate email template');
    }
  }

  /**
   * Generate wellness reminder email template
   */
  private generateWellnessReminderTemplate(data: WellnessReminderEmailData): string {
    try {
      const sanitizedMagicLink = sanitizeUrl(data.magicLink);

      return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Wellness Check Reminder</title>
</head>
<body style="margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; background-color: #f5f5f5;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color: #f5f5f5; padding: 40px 20px;">
    <tr>
      <td align="center">
        <table width="600" cellpadding="0" cellspacing="0" style="background-color: #ffffff; border-radius: 8px; box-shadow: 0 2px 4px rgba(0,0,0,0.1);">
          <!-- Header -->
          <tr>
            <td style="padding: 40px 40px 20px; text-align: center; background: linear-gradient(135deg, #f59e0b 0%, #d97706 100%); border-radius: 8px 8px 0 0;">
              <h1 style="margin: 0; color: #ffffff; font-size: 28px; font-weight: 600;">Reminder: Wellness Check</h1>
            </td>
          </tr>

          <!-- Content -->
          <tr>
            <td style="padding: 40px;">
              <p style="margin: 0 0 16px; color: #4a5568; font-size: 16px; line-height: 1.6;">
                Hi ${escapeHtml(data.athleteName)},
              </p>

              <p style="margin: 0 0 16px; color: #4a5568; font-size: 16px; line-height: 1.6;">
                This is a friendly reminder to complete your wellness questionnaire: <strong>${escapeHtml(data.templateName)}</strong>.
              </p>

              <p style="margin: 0 0 24px; color: #4a5568; font-size: 16px; line-height: 1.6;">
                Your feedback is important to <strong>${escapeHtml(data.coachName)}</strong> and the team at <strong>${escapeHtml(data.organizationName)}</strong>.
              </p>

              <!-- CTA Button -->
              <table width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td align="center">
                    <a href="${sanitizedMagicLink}" style="display: inline-block; padding: 14px 32px; background: linear-gradient(135deg, #f59e0b 0%, #d97706 100%); color: #ffffff; text-decoration: none; border-radius: 6px; font-weight: 600; font-size: 16px;">
                      Complete Now
                    </a>
                  </td>
                </tr>
              </table>

              <p style="margin: 32px 0 16px; color: #718096; font-size: 14px; line-height: 1.6;">
                Or copy and paste this link into your browser:
              </p>

              <p style="margin: 0 0 24px; color: #f59e0b; font-size: 14px; word-break: break-all;">
                ${escapeHtml(data.magicLink)}
              </p>

              <p style="margin: 0; color: #dc2626; font-size: 13px; line-height: 1.6; font-weight: 500;">
                ⏰ This link expires in ${data.hoursUntilExpiry} hours.
              </p>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="padding: 20px 40px; background-color: #f7fafc; border-radius: 0 0 8px 8px; text-align: center;">
              <p style="margin: 0; color: #a0aec0; font-size: 12px;">
                This email was sent by ${escapeHtml(data.organizationName)} via AthleteMetrics.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
      `.trim();
    } catch (error) {
      console.error('Failed to generate wellness reminder email template:', error);
      throw new Error('Failed to generate email template');
    }
  }

  /**
   * Generate wellness alert email template (for coaches)
   */
  private generateWellnessAlertTemplate(data: WellnessAlertEmailData): string {
    try {
      const sanitizedViewLink = sanitizeUrl(data.viewLink);

      return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Wellness Alert</title>
</head>
<body style="margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; background-color: #f5f5f5;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color: #f5f5f5; padding: 40px 20px;">
    <tr>
      <td align="center">
        <table width="600" cellpadding="0" cellspacing="0" style="background-color: #ffffff; border-radius: 8px; box-shadow: 0 2px 4px rgba(0,0,0,0.1);">
          <!-- Header -->
          <tr>
            <td style="padding: 40px 40px 20px; text-align: center; background: linear-gradient(135deg, #ef4444 0%, #dc2626 100%); border-radius: 8px 8px 0 0;">
              <h1 style="margin: 0; color: #ffffff; font-size: 28px; font-weight: 600;">⚠️ Wellness Alert</h1>
            </td>
          </tr>

          <!-- Content -->
          <tr>
            <td style="padding: 40px;">
              <p style="margin: 0 0 16px; color: #4a5568; font-size: 16px; line-height: 1.6;">
                Hi ${escapeHtml(data.coachName)},
              </p>

              <p style="margin: 0 0 16px; color: #4a5568; font-size: 16px; line-height: 1.6;">
                An automated wellness alert has been triggered for <strong>${escapeHtml(data.athleteName)}</strong>.
              </p>

              <!-- Alert Box -->
              <table width="100%" cellpadding="0" cellspacing="0" style="margin: 24px 0; background-color: #fef2f2; border-left: 4px solid #ef4444; border-radius: 4px;">
                <tr>
                  <td style="padding: 16px;">
                    <p style="margin: 0 0 8px; color: #991b1b; font-size: 14px; font-weight: 600; text-transform: uppercase;">
                      ${escapeHtml(data.alertType)}
                    </p>
                    <p style="margin: 0; color: #7f1d1d; font-size: 15px; line-height: 1.5;">
                      ${escapeHtml(data.summary)}
                    </p>
                  </td>
                </tr>
              </table>

              <p style="margin: 24px 0 32px; color: #4a5568; font-size: 16px; line-height: 1.6;">
                We recommend checking in with this athlete to ensure they're receiving the support they need.
              </p>

              <!-- CTA Button -->
              <table width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td align="center">
                    <a href="${sanitizedViewLink}" style="display: inline-block; padding: 14px 32px; background: linear-gradient(135deg, #ef4444 0%, #dc2626 100%); color: #ffffff; text-decoration: none; border-radius: 6px; font-weight: 600; font-size: 16px;">
                      View Athlete Wellness Data
                    </a>
                  </td>
                </tr>
              </table>

              <p style="margin: 32px 0 0; color: #718096; font-size: 13px; line-height: 1.6;">
                This is an automated notification based on wellness questionnaire responses. Please use your professional judgment when following up with athletes.
              </p>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="padding: 20px 40px; background-color: #f7fafc; border-radius: 0 0 8px 8px; text-align: center;">
              <p style="margin: 0; color: #a0aec0; font-size: 12px;">
                AthleteMetrics - Athletic Performance & Wellness Tracking
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
      `.trim();
    } catch (error) {
      console.error('Failed to generate wellness alert email template:', error);
      throw new Error('Failed to generate email template');
    }
  }

  /**
   * Generate account linked notification email template
   */
  private generateAccountLinkedTemplate(data: AccountLinkedNotificationData): string {
    try {
      const orgList = data.linkedOrganizations.map(org => escapeHtml(org)).join(', ');

      return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Accounts Linked - AthleteMetrics</title>
</head>
<body style="margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; background-color: #f5f5f5;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color: #f5f5f5; padding: 40px 20px;">
    <tr>
      <td align="center">
        <table width="600" cellpadding="0" cellspacing="0" style="background-color: #ffffff; border-radius: 8px; box-shadow: 0 2px 4px rgba(0,0,0,0.1);">
          <!-- Header -->
          <tr>
            <td style="padding: 40px 40px 20px; text-align: center; background: linear-gradient(135deg, #8b5cf6 0%, #6366f1 100%); border-radius: 8px 8px 0 0;">
              <h1 style="margin: 0; color: #ffffff; font-size: 28px; font-weight: 600;">Accounts Linked</h1>
            </td>
          </tr>

          <!-- Content -->
          <tr>
            <td style="padding: 40px;">
              <p style="margin: 0 0 16px; color: #4a5568; font-size: 16px; line-height: 1.6;">
                Hi ${escapeHtml(data.userName)},
              </p>

              <p style="margin: 0 0 16px; color: #4a5568; font-size: 16px; line-height: 1.6;">
                Good news! Your AthleteMetrics account has been automatically linked to an existing global athlete profile: <strong>${escapeHtml(data.globalAthleteName)}</strong>.
              </p>

              <p style="margin: 0 0 24px; color: #4a5568; font-size: 16px; line-height: 1.6;">
                This means you can now view all your performance data from the following organizations in one unified dashboard:
              </p>

              <!-- Organizations List -->
              <table width="100%" cellpadding="0" cellspacing="0" style="margin: 0 0 24px; background-color: #f8fafc; border-radius: 6px;">
                <tr>
                  <td style="padding: 16px;">
                    <p style="margin: 0; color: #6366f1; font-size: 15px; font-weight: 600;">
                      ${orgList}
                    </p>
                  </td>
                </tr>
              </table>

              <p style="margin: 0 0 16px; color: #4a5568; font-size: 16px; line-height: 1.6;">
                You can manage your cross-organization data sharing and privacy settings at any time from your profile.
              </p>

              <p style="margin: 0; color: #718096; font-size: 14px; line-height: 1.6;">
                If you don't recognize this activity or wish to unlink your accounts, please visit your global athlete profile settings.
              </p>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="padding: 20px 40px; background-color: #f7fafc; border-radius: 0 0 8px 8px; text-align: center;">
              <p style="margin: 0; color: #a0aec0; font-size: 12px;">
                AthleteMetrics - Cross-Organization Performance Tracking
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
      `.trim();
    } catch (error) {
      console.error('Failed to generate account linked email template:', error);
      throw new Error('Failed to generate email template');
    }
  }

  /**
   * Generate claim verification email template
   */
  private generateClaimVerificationTemplate(data: ClaimVerificationEmailData): string {
    try {
      const sanitizedLink = sanitizeUrl(data.verificationLink);

      return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Verify Email to Link Account</title>
</head>
<body style="margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; background-color: #f5f5f5;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color: #f5f5f5; padding: 40px 20px;">
    <tr>
      <td align="center">
        <table width="600" cellpadding="0" cellspacing="0" style="background-color: #ffffff; border-radius: 8px; box-shadow: 0 2px 4px rgba(0,0,0,0.1);">
          <!-- Header -->
          <tr>
            <td style="padding: 40px 40px 20px; text-align: center; background: linear-gradient(135deg, #06b6d4 0%, #0891b2 100%); border-radius: 8px 8px 0 0;">
              <h1 style="margin: 0; color: #ffffff; font-size: 28px; font-weight: 600;">Verify Email to Link Account</h1>
            </td>
          </tr>

          <!-- Content -->
          <tr>
            <td style="padding: 40px;">
              <p style="margin: 0 0 16px; color: #4a5568; font-size: 16px; line-height: 1.6;">
                Hi,
              </p>

              <p style="margin: 0 0 16px; color: #4a5568; font-size: 16px; line-height: 1.6;">
                <strong>${escapeHtml(data.userName)}</strong> has requested to link this email address to their AthleteMetrics global athlete profile.
              </p>

              <p style="margin: 0 0 24px; color: #4a5568; font-size: 16px; line-height: 1.6;">
                If you own this email address and want to link your accounts, click the button below to verify:
              </p>

              <!-- CTA Button -->
              <table width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td align="center">
                    <a href="${sanitizedLink}" style="display: inline-block; padding: 14px 32px; background: linear-gradient(135deg, #06b6d4 0%, #0891b2 100%); color: #ffffff; text-decoration: none; border-radius: 6px; font-weight: 600; font-size: 16px;">
                      Verify & Link Account
                    </a>
                  </td>
                </tr>
              </table>

              <p style="margin: 32px 0 16px; color: #718096; font-size: 14px; line-height: 1.6;">
                Or copy and paste this link into your browser:
              </p>

              <p style="margin: 0 0 24px; color: #06b6d4; font-size: 14px; word-break: break-all;">
                ${escapeHtml(data.verificationLink)}
              </p>

              <p style="margin: 0 0 16px; color: #a0aec0; font-size: 12px; line-height: 1.6;">
                This link will expire in 24 hours.
              </p>

              <p style="margin: 0; color: #a0aec0; font-size: 12px; line-height: 1.6;">
                If you didn't request this or don't recognize the user, you can safely ignore this email.
              </p>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="padding: 20px 40px; background-color: #f7fafc; border-radius: 0 0 8px 8px; text-align: center;">
              <p style="margin: 0; color: #a0aec0; font-size: 12px;">
                AthleteMetrics - Cross-Organization Performance Tracking
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
      `.trim();
    } catch (error) {
      console.error('Failed to generate claim verification email template:', error);
      throw new Error('Failed to generate email template');
    }
  }

  /**
   * Generate event invitation email template
   */
  private generateEventInvitationTemplate(data: EventInvitationEmailData): string {
    try {
      const sanitizedAcceptUrl = sanitizeUrl(data.acceptUrl);
      const recipientName = data.recipientName || 'there';
      const eventDate = data.eventDate.toLocaleDateString('en-US', {
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        timeZone: 'UTC'
      });
      const eventTime = data.eventDate.toLocaleTimeString('en-US', {
        hour: 'numeric',
        minute: '2-digit',
        timeZone: 'UTC'
      });

      const expiryDays = Math.ceil((data.expiresAt.getTime() - Date.now()) / (24 * 60 * 60 * 1000));

      return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Event Invitation</title>
</head>
<body style="margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; background-color: #f5f5f5;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color: #f5f5f5; padding: 40px 20px;">
    <tr>
      <td align="center">
        <table width="600" cellpadding="0" cellspacing="0" style="background-color: #ffffff; border-radius: 8px; box-shadow: 0 2px 4px rgba(0,0,0,0.1);">
          <!-- Header -->
          <tr>
            <td style="padding: 40px 40px 20px; text-align: center; background: linear-gradient(135deg, #3b82f6 0%, #2563eb 100%); border-radius: 8px 8px 0 0;">
              <h1 style="margin: 0; color: #ffffff; font-size: 28px; font-weight: 600;">You're Invited!</h1>
            </td>
          </tr>

          <!-- Content -->
          <tr>
            <td style="padding: 40px;">
              <p style="margin: 0 0 16px; color: #4a5568; font-size: 16px; line-height: 1.6;">
                Hi ${escapeHtml(recipientName)},
              </p>

              <p style="margin: 0 0 16px; color: #4a5568; font-size: 16px; line-height: 1.6;">
                <strong>${escapeHtml(data.inviterName)}</strong>${data.organizationName ? ` from <strong>${escapeHtml(data.organizationName)}</strong>` : ''} has invited you to participate in:
              </p>

              <!-- Event Details Box -->
              <table width="100%" cellpadding="0" cellspacing="0" style="margin: 24px 0; background: linear-gradient(135deg, #eff6ff 0%, #dbeafe 100%); border-left: 4px solid #3b82f6; border-radius: 4px;">
                <tr>
                  <td style="padding: 20px;">
                    <h2 style="margin: 0 0 12px; color: #1e40af; font-size: 22px; font-weight: 600;">
                      ${escapeHtml(data.eventName)}
                    </h2>
                    <p style="margin: 0 0 8px; color: #1e3a8a; font-size: 15px;">
                      <strong>📅 Date:</strong> ${eventDate}
                    </p>
                    <p style="margin: 0 0 8px; color: #1e3a8a; font-size: 15px;">
                      <strong>🕐 Time:</strong> ${eventTime}
                    </p>
                    ${data.eventLocation ? `
                    <p style="margin: 0; color: #1e3a8a; font-size: 15px;">
                      <strong>📍 Location:</strong> ${escapeHtml(data.eventLocation)}
                    </p>
                    ` : ''}
                  </td>
                </tr>
              </table>

              <p style="margin: 24px 0 32px; color: #4a5568; font-size: 16px; line-height: 1.6;">
                Click the button below to view the full event details and confirm your participation:
              </p>

              <!-- CTA Button -->
              <table width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td align="center">
                    <a href="${sanitizedAcceptUrl}" style="display: inline-block; padding: 14px 32px; background: linear-gradient(135deg, #3b82f6 0%, #2563eb 100%); color: #ffffff; text-decoration: none; border-radius: 6px; font-weight: 600; font-size: 16px;">
                      View Invitation & Register
                    </a>
                  </td>
                </tr>
              </table>

              <p style="margin: 32px 0 16px; color: #718096; font-size: 14px; line-height: 1.6;">
                Or copy and paste this link into your browser:
              </p>

              <p style="margin: 0 0 24px; color: #3b82f6; font-size: 14px; word-break: break-all;">
                ${sanitizedAcceptUrl}
              </p>

              <p style="margin: 0; color: #a0aec0; font-size: 12px; line-height: 1.6;">
                This invitation will expire in ${expiryDays} day${expiryDays !== 1 ? 's' : ''}.
              </p>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="padding: 20px 40px; background-color: #f7fafc; border-radius: 0 0 8px 8px; text-align: center;">
              <p style="margin: 0; color: #a0aec0; font-size: 12px;">
                This email was sent by ${data.organizationName ? escapeHtml(data.organizationName) : 'AthleteMetrics'} via AthleteMetrics Events. If you weren't expecting this invitation, you can safely ignore this email.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
      `.trim();
    } catch (error) {
      console.error('Failed to generate event invitation email template:', error);
      throw new Error('Failed to generate email template');
    }
  }

  /**
   * Generate report shared notification template
   */
  private generateReportSharedTemplate(data: ReportSharedEmailData): string {
    try {
      const sanitizedViewUrl = sanitizeUrl(data.viewUrl);

      return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>New Performance Report</title>
</head>
<body style="margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; background-color: #f5f5f5;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color: #f5f5f5; padding: 40px 20px;">
    <tr>
      <td align="center">
        <table width="600" cellpadding="0" cellspacing="0" style="background-color: #ffffff; border-radius: 8px; box-shadow: 0 2px 4px rgba(0,0,0,0.1);">
          <!-- Header -->
          <tr>
            <td style="padding: 40px 40px 20px; text-align: center; background: linear-gradient(135deg, #3b82f6 0%, #2563eb 100%); border-radius: 8px 8px 0 0;">
              <h1 style="margin: 0; color: #ffffff; font-size: 28px; font-weight: 600;">New Performance Report</h1>
            </td>
          </tr>

          <!-- Content -->
          <tr>
            <td style="padding: 40px;">
              <h2 style="margin: 0 0 20px; color: #1a202c; font-size: 22px; font-weight: 600;">
                Your coach shared a report with you
              </h2>

              <p style="margin: 0 0 16px; color: #4a5568; font-size: 16px; line-height: 1.6;">
                Hi ${escapeHtml(data.athleteName)},
              </p>

              <p style="margin: 0 0 16px; color: #4a5568; font-size: 16px; line-height: 1.6;">
                <strong>${escapeHtml(data.coachName)}</strong> from <strong>${escapeHtml(data.organizationName)}</strong> has shared a performance report with you:
              </p>

              <!-- Report Details Box -->
              <table width="100%" cellpadding="0" cellspacing="0" style="margin: 24px 0; background: linear-gradient(135deg, #eff6ff 0%, #dbeafe 100%); border-left: 4px solid #3b82f6; border-radius: 4px;">
                <tr>
                  <td style="padding: 20px;">
                    <h3 style="margin: 0 0 8px; color: #1e40af; font-size: 18px; font-weight: 600;">
                      ${escapeHtml(data.reportName)}
                    </h3>
                    ${data.message ? `
                    <p style="margin: 12px 0 0; color: #1e3a8a; font-size: 15px; line-height: 1.5; font-style: italic; padding-top: 12px; border-top: 1px solid #bfdbfe;">
                      "${escapeHtml(data.message)}"
                    </p>
                    ` : ''}
                  </td>
                </tr>
              </table>

              <p style="margin: 24px 0 32px; color: #4a5568; font-size: 16px; line-height: 1.6;">
                Click the button below to view your performance report and track your progress:
              </p>

              <!-- CTA Button -->
              <table width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td align="center">
                    <a href="${sanitizedViewUrl}" style="display: inline-block; padding: 14px 32px; background: linear-gradient(135deg, #3b82f6 0%, #2563eb 100%); color: #ffffff; text-decoration: none; border-radius: 6px; font-weight: 600; font-size: 16px;">
                      View Report
                    </a>
                  </td>
                </tr>
              </table>

              <p style="margin: 32px 0 16px; color: #718096; font-size: 14px; line-height: 1.6;">
                Or copy and paste this link into your browser:
              </p>

              <p style="margin: 0 0 24px; color: #3b82f6; font-size: 14px; word-break: break-all;">
                ${escapeHtml(sanitizedViewUrl)}
              </p>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="padding: 20px 40px; background-color: #f7fafc; border-radius: 0 0 8px 8px; text-align: center;">
              <p style="margin: 0; color: #a0aec0; font-size: 12px;">
                This email was sent by ${escapeHtml(data.organizationName)} via AthleteMetrics. Your coach is tracking your progress and sharing insights to help you improve.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
      `.trim();
    } catch (error) {
      console.error('Failed to generate report shared email template:', error);
      throw new Error('Failed to generate email template');
    }
  }
  // ============================================================================
  // COPPA Email Methods
  // ============================================================================

  /**
   * Send the FTC-required parental consent request email.
   *
   * FTC requirements (16 C.F.R. § 312.4(b)):
   * 1. Notice of what information is collected
   * 2. How it's used
   * 3. Parent's right to refuse or revoke
   * 4. AI disclosure (added for AI consent)
   *
   * SECURITY: consentToken is the RAW token — it goes in the link only,
   * never logged or stored in the DB. Approve/Deny links use GET + POST
   * respectively via the /consent/:token page.
   */
  async sendParentalConsentRequest(
    parentEmail: string,
    data: {
      athleteName: string;
      consentToken: string;
      consentId: string;
      expiresAt: Date;
      joinRequests?: ConsentJoinRequest[];
    }
  ): Promise<boolean> {
    if (!isValidEmail(parentEmail)) {
      console.error('[COPPA Email] Invalid parent email format');
      return false;
    }

    const baseUrl = appUrl();
    const consentPageUrl = sanitizeUrl(`${baseUrl}/consent/${data.consentToken}`);
    const expiryStr = escapeHtml(data.expiresAt.toLocaleDateString('en-US', {
      year: 'numeric', month: 'long', day: 'numeric'
    }));
    const athleteName = escapeHtml(data.athleteName);
    // Organization names are user-controlled: one line each (plain text), escaped (HTML)
    const joinEffects = (data.joinRequests ?? []).map((r) => consentJoinEffect(r).replace(/\s+/g, ' '));

    try {
      const html = `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><title>Parental Consent Required</title></head>
<body style="margin:0;padding:0;background:#f7fafc;font-family:Arial,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f7fafc;padding:40px 20px;">
    <tr>
      <td align="center">
        <table width="600" cellpadding="0" cellspacing="0" style="background:#fff;border-radius:8px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,0.08);">
          <!-- Header -->
          <tr>
            <td style="padding:32px 40px;background:linear-gradient(135deg,#3b82f6,#2563eb);">
              <h1 style="margin:0;color:#fff;font-size:22px;">Parental Consent Required</h1>
              <p style="margin:8px 0 0;color:#bfdbfe;font-size:14px;">AthleteMetrics — Youth Athlete Platform</p>
            </td>
          </tr>

          <!-- Body -->
          <tr>
            <td style="padding:32px 40px;">
              <p style="margin:0 0 16px;color:#1a202c;font-size:16px;">Dear Parent or Guardian,</p>

              <p style="margin:0 0 16px;color:#4a5568;font-size:15px;line-height:1.6;">
                <strong>${athleteName}</strong> has registered for an account on AthleteMetrics, an athletic performance
                tracking platform. Because your child is under 13 years of age, the Children's Online Privacy Protection
                Act (COPPA) requires us to obtain your verifiable consent before we can activate their account.
              </p>
              ${joinEffects.map((effect) => `
              <p style="margin:0 0 16px;color:#1a202c;font-size:15px;line-height:1.6;"><strong>${escapeHtml(effect)}</strong></p>`).join('')}

              <h2 style="margin:24px 0 8px;color:#2d3748;font-size:16px;">What Information We Collect</h2>
              <ul style="margin:0 0 16px;color:#4a5568;font-size:15px;line-height:1.8;padding-left:20px;">
                <li>Name, username, and email address</li>
                <li>Date of birth (used for age-appropriate content)</li>
                <li>Athletic performance measurements (times, distances, heights)</li>
                <li>Team and organization membership</li>
              </ul>

              <h2 style="margin:24px 0 8px;color:#2d3748;font-size:16px;">How We Use This Information</h2>
              <ul style="margin:0 0 16px;color:#4a5568;font-size:15px;line-height:1.8;padding-left:20px;">
                <li>Track and display athletic performance data to coaches and the athlete</li>
                <li>Generate performance reports and progress summaries</li>
                <li>Communicate with the athlete about their training data</li>
              </ul>

              <h2 style="margin:24px 0 8px;color:#2d3748;font-size:16px;">AI Coaching Features (Optional)</h2>
              <p style="margin:0 0 16px;color:#4a5568;font-size:15px;line-height:1.6;">
                AthleteMetrics offers optional AI-powered coaching insights. On the next page, you will be
                asked separately whether to enable AI features for your child's account. This consent is
                optional and can be changed at any time.
              </p>

              <h2 style="margin:24px 0 8px;color:#2d3748;font-size:16px;">Your Rights</h2>
              <ul style="margin:0 0 24px;color:#4a5568;font-size:15px;line-height:1.8;padding-left:20px;">
                <li>Review your child's information at any time by contacting us</li>
                <li>Request deletion of your child's data</li>
                <li>Revoke this consent at any time</li>
                <li>Refuse to provide consent without penalty (account will not be activated)</li>
              </ul>

              <p style="margin:0 0 8px;color:#4a5568;font-size:14px;">
                This link expires on <strong>${expiryStr}</strong>.
              </p>

              <!-- CTA Buttons -->
              <table width="100%" cellpadding="0" cellspacing="0" style="margin:24px 0;">
                <tr>
                  <td align="center" style="padding:8px;">
                    <a href="${consentPageUrl}" style="display:inline-block;padding:14px 32px;background:#16a34a;color:#fff;text-decoration:none;border-radius:6px;font-weight:600;font-size:16px;margin:4px;">
                      Review and Respond
                    </a>
                  </td>
                </tr>
              </table>

              <p style="margin:16px 0 0;color:#718096;font-size:13px;line-height:1.6;">
                If you did not expect this email, your child may have registered without your knowledge.
                You can safely ignore this email and the account will not be activated.
                Questions? Contact us at <a href="mailto:privacy@athletemetrics.app" style="color:#3b82f6;">privacy@athletemetrics.app</a>.
              </p>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="padding:20px 40px;background:#f7fafc;border-radius:0 0 8px 8px;text-align:center;">
              <p style="margin:0;color:#a0aec0;font-size:12px;">
                AthleteMetrics | Youth Athlete Performance Platform<br>
                This email is required by federal law (COPPA, 15 U.S.C. §§ 6501–6506).
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`.trim();

      const textAthleteName = data.athleteName.replace(/\s+/g, ' ');
      const text = `Parental Consent Required for ${textAthleteName}\n\n` +
        `${textAthleteName} has registered for AthleteMetrics. Because they are under 13, ` +
        `federal law (COPPA) requires your consent before we can activate their account.\n\n` +
        joinEffects.map((effect) => `${effect}\n\n`).join('') +
        `Review and respond here: ${consentPageUrl}\n\n` +
        `This link expires on ${data.expiresAt.toLocaleDateString()}.\n\n` +
        `If you did not expect this, you can safely ignore it.`;

      return await this.sendEmail({
        to: parentEmail,
        subject: `Action Required: Parental Consent for ${athleteName}'s AthleteMetrics Account`,
        html,
        text,
      });
    } catch (error) {
      console.error('[COPPA Email] sendParentalConsentRequest failed:', error);
      return false;
    }
  }

  /**
   * Notify athlete that their account is now active (consent confirmed).
   */
  async sendConsentConfirmedNotification(
    athleteEmail: string,
    data: { athleteName: string }
  ): Promise<boolean> {
    if (!athleteEmail || !isValidEmail(athleteEmail)) {
      console.warn('[COPPA Email] Skipping consent confirmed notification — no valid athlete email');
      return false;
    }

    const athleteName = escapeHtml(data.athleteName);

    try {
      const html = `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><title>Account Activated</title></head>
<body style="margin:0;padding:0;background:#f7fafc;font-family:Arial,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f7fafc;padding:40px 20px;">
    <tr><td align="center">
      <table width="600" cellpadding="0" cellspacing="0" style="background:#fff;border-radius:8px;box-shadow:0 2px 8px rgba(0,0,0,0.08);">
        <tr>
          <td style="padding:32px 40px;background:linear-gradient(135deg,#16a34a,#15803d);">
            <h1 style="margin:0;color:#fff;font-size:22px;">Your Account is Active!</h1>
          </td>
        </tr>
        <tr>
          <td style="padding:32px 40px;">
            <p style="margin:0 0 16px;color:#1a202c;font-size:16px;">Hi ${athleteName},</p>
            <p style="margin:0 0 16px;color:#4a5568;font-size:15px;line-height:1.6;">
              Great news! A parent or guardian has approved your AthleteMetrics account.
              You can now log in and start tracking your athletic performance.
            </p>
            <p style="margin:0;color:#718096;font-size:14px;">Welcome to the team!</p>
          </td>
        </tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`.trim();

      return await this.sendEmail({
        to: athleteEmail,
        subject: 'Your AthleteMetrics Account is Now Active',
        html,
        text: `Hi ${data.athleteName},\n\nYour AthleteMetrics account has been approved by a parent or guardian. You can now log in!`,
      });
    } catch (error) {
      console.error('[COPPA Email] sendConsentConfirmedNotification failed:', error);
      return false;
    }
  }

  /**
   * Send data export ready notification to a parent.
   * Includes a one-time download link (expires in 7 days).
   */
  async sendExportReadyNotification(
    parentEmail: string,
    data: {
      athleteName: string;
      downloadUrl: string;
      expiresAt: Date;
    }
  ): Promise<boolean> {
    if (!isValidEmail(parentEmail)) {
      console.error('[COPPA Email] Invalid parent email for export notification');
      return false;
    }

    const baseUrl = appUrl();
    const downloadUrl = sanitizeUrl(data.downloadUrl);
    const expiryStr = escapeHtml(data.expiresAt.toLocaleDateString('en-US', {
      year: 'numeric', month: 'long', day: 'numeric'
    }));
    const athleteName = escapeHtml(data.athleteName);

    try {
      const html = `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><title>Data Export Ready</title></head>
<body style="margin:0;padding:0;background:#f7fafc;font-family:Arial,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f7fafc;padding:40px 20px;">
    <tr>
      <td align="center">
        <table width="600" cellpadding="0" cellspacing="0" style="background:#fff;border-radius:8px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,0.08);">
          <!-- Header -->
          <tr>
            <td style="padding:32px 40px;background:linear-gradient(135deg,#3b82f6,#2563eb);">
              <h1 style="margin:0;color:#fff;font-size:22px;">Data Export Ready</h1>
              <p style="margin:8px 0 0;color:#bfdbfe;font-size:14px;">AthleteMetrics — Youth Athlete Platform</p>
            </td>
          </tr>

          <!-- Body -->
          <tr>
            <td style="padding:32px 40px;">
              <p style="margin:0 0 16px;color:#1a202c;font-size:16px;">Dear Parent or Guardian,</p>

              <p style="margin:0 0 16px;color:#4a5568;font-size:15px;line-height:1.6;">
                The data export for <strong>${athleteName}</strong> is ready to download.
                This file contains all personal information AthleteMetrics holds for this account,
                including profile data, performance measurements, wellness responses, and event participation.
              </p>

              <p style="margin:0 0 8px;color:#718096;font-size:14px;">
                <strong>Important:</strong> This download link is for one-time use and expires on
                <strong>${expiryStr}</strong>. After you click the link, it cannot be used again.
              </p>

              <!-- CTA Button -->
              <table width="100%" cellpadding="0" cellspacing="0" style="margin:24px 0;">
                <tr>
                  <td align="center" style="padding:8px;">
                    <a href="${downloadUrl}" style="display:inline-block;padding:14px 32px;background:#3b82f6;color:#fff;text-decoration:none;border-radius:6px;font-weight:600;font-size:16px;">
                      Download Data Export
                    </a>
                  </td>
                </tr>
              </table>

              <p style="margin:16px 0 0;color:#4a5568;font-size:14px;line-height:1.6;">
                The export file is in JSON format. If you did not expect this export or have questions,
                contact us at <a href="mailto:privacy@athletemetrics.app" style="color:#3b82f6;">privacy@athletemetrics.app</a>.
              </p>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="padding:20px 40px;background:#f7fafc;border-radius:0 0 8px 8px;text-align:center;">
              <p style="margin:0;color:#a0aec0;font-size:12px;">
                AthleteMetrics | Youth Athlete Performance Platform<br>
                Your data rights are protected under COPPA (15 U.S.C. §§ 6501–6506).
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`.trim();

      const text = `Data Export Ready for ${data.athleteName}\n\n` +
        `The data export is ready. Download it at: ${data.downloadUrl}\n\n` +
        `This is a one-time download link. It expires on ${expiryStr}.\n\n` +
        `Questions? Contact privacy@athletemetrics.app`;

      return await this.sendEmail({
        to: parentEmail,
        subject: `Data Export Ready — ${data.athleteName}`,
        html,
        text,
      });
    } catch (error) {
      console.error('[COPPA Email] sendExportReadyNotification failed:', error);
      return false;
    }
  }

  /** To the verified parents who do not get the link when an org admin asks for a data export. Never the link or the address that got it. */
  async sendExportNoticeToOtherParent(parentEmail: string, data: { athleteName: string }): Promise<boolean> {
    if (!isValidEmail(parentEmail)) {
      console.error('[COPPA Email] Invalid parent email for export notice');
      return false;
    }
    const paragraphs = (athleteName: string) => [
      'Dear Parent or Guardian,',
      `An organization admin requested an export of the data that AthleteMetrics holds about ${athleteName}. The download link goes only to another verified parent or guardian, not to the organization.`,
      'You do not need to do anything. To get your own copy, sign in and request it on the page of your child. If you did not expect this or have questions, contact privacy@athletemetrics.app.',
    ];
    try {
      return await this.sendEmail({
        to: parentEmail,
        subject: `Data export requested for ${data.athleteName}`,
        html: `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><title>Data Export Requested</title></head>
<body style="margin:0;padding:32px;font-family:Arial,sans-serif;color:#1a202c;font-size:15px;line-height:1.6;">
${paragraphs(escapeHtml(data.athleteName)).map((text) => `<p style="margin:0 0 16px;">${text}</p>`).join('\n')}
</body>
</html>`,
        text: paragraphs(data.athleteName).join('\n\n'),
      });
    } catch (error) {
      console.error('[COPPA Email] sendExportNoticeToOtherParent failed:', error);
      return false;
    }
  }

  /**
   * Send a parent invitation email.
   *
   * Sent when an org admin invites a parent/guardian via the invitation system.
   * Includes the athlete's name so the parent knows whose account they're linking.
   */
  async sendParentInvitation(
    parentEmail: string,
    data: {
      parentName?: string;
      athleteName: string;
      organizationName: string;
      invitationLink: string;
      expiryDays: number;
    }
  ): Promise<boolean> {
    if (!isValidEmail(parentEmail)) {
      console.error('[Email] Invalid parent email for parent invitation');
      return false;
    }

    const invitationLink = sanitizeUrl(data.invitationLink, 'invitation');
    const parentName = escapeHtml(data.parentName || 'Parent/Guardian');
    const athleteName = escapeHtml(data.athleteName);
    const orgName = escapeHtml(data.organizationName);
    const expiryDays = Math.max(1, Math.min(90, data.expiryDays));

    const html = `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><title>Parent Account Invitation</title></head>
<body style="margin:0;padding:0;background:#f7fafc;font-family:Arial,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f7fafc;padding:40px 20px;">
    <tr>
      <td align="center">
        <table width="600" cellpadding="0" cellspacing="0" style="background:#fff;border-radius:8px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,0.08);">
          <tr>
            <td style="background:#4f46e5;padding:32px 40px;">
              <h1 style="margin:0;color:#fff;font-size:24px;">AthleteMetrics</h1>
            </td>
          </tr>
          <tr>
            <td style="padding:40px;">
              <h2 style="margin:0 0 16px;color:#1a202c;font-size:20px;">Parent Account Invitation</h2>
              <p style="margin:0 0 16px;color:#4a5568;font-size:16px;">
                Hello ${parentName},
              </p>
              <p style="margin:0 0 16px;color:#4a5568;font-size:16px;">
                You have been invited to create a parent account on AthleteMetrics to monitor
                <strong>${athleteName}</strong>'s athletic progress at <strong>${orgName}</strong>.
              </p>
              <p style="margin:0 0 24px;color:#4a5568;font-size:16px;">
                As a parent, you will have read-only access to view ${athleteName}'s measurements,
                reports, and performance history.
              </p>
              <table cellpadding="0" cellspacing="0" style="margin:0 0 24px;">
                <tr>
                  <td style="background:#4f46e5;border-radius:6px;padding:14px 28px;">
                    <a href="${invitationLink}" style="color:#fff;text-decoration:none;font-size:16px;font-weight:600;">
                      Create Your Parent Account
                    </a>
                  </td>
                </tr>
              </table>
              <p style="margin:0 0 8px;color:#718096;font-size:14px;">
                This invitation expires in ${expiryDays} day${expiryDays !== 1 ? 's' : ''}.
              </p>
              <p style="margin:0;color:#718096;font-size:14px;">
                If you did not expect this invitation, you can safely ignore this email.
              </p>
            </td>
          </tr>
          <tr>
            <td style="background:#f7fafc;padding:24px 40px;border-top:1px solid #e2e8f0;">
              <p style="margin:0;color:#a0aec0;font-size:12px;text-align:center;">
                AthleteMetrics — Athlete Performance Tracking
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

    return this.sendEmail({
      to: parentEmail,
      subject: `You're invited to monitor ${data.athleteName}'s progress on AthleteMetrics`,
      html,
    });
  }

  /**
   * Send data deletion request confirmation to the parent/requester.
   * Confirms that the request was received and is pending site admin review.
   */
  async sendDeletionRequestConfirmation(
    toEmail: string,
    data: {
      athleteName: string;
      requestId: string;
    }
  ): Promise<boolean> {
    if (!isValidEmail(toEmail)) {
      console.error('[COPPA Email] Invalid email for deletion request confirmation');
      return false;
    }

    const athleteName = escapeHtml(data.athleteName);
    const requestId = escapeHtml(data.requestId);

    try {
      const html = `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><title>Data Deletion Request Received</title></head>
<body style="margin:0;padding:0;background:#f7fafc;font-family:Arial,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f7fafc;padding:40px 20px;">
    <tr>
      <td align="center">
        <table width="600" cellpadding="0" cellspacing="0" style="background:#fff;border-radius:8px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,0.08);">
          <tr>
            <td style="padding:32px 40px;background:linear-gradient(135deg,#dc2626,#b91c1c);">
              <h1 style="margin:0;color:#fff;font-size:22px;">Data Deletion Request Received</h1>
              <p style="margin:8px 0 0;color:#fecaca;font-size:14px;">AthleteMetrics — Youth Athlete Platform</p>
            </td>
          </tr>
          <tr>
            <td style="padding:32px 40px;">
              <p style="margin:0 0 16px;color:#1a202c;font-size:16px;">Dear Parent or Guardian,</p>
              <p style="margin:0 0 16px;color:#4a5568;font-size:15px;line-height:1.6;">
                We have received your request to delete the AthleteMetrics account and data for
                <strong>${athleteName}</strong>. Your request is now under review by our team.
              </p>
              <p style="margin:0 0 16px;color:#4a5568;font-size:15px;line-height:1.6;">
                <strong>Request ID:</strong> <code style="background:#f1f5f9;padding:2px 6px;border-radius:4px;font-size:13px;">${requestId}</code>
              </p>
              <p style="margin:0 0 16px;color:#4a5568;font-size:15px;line-height:1.6;">
                Once the deletion is processed, you will receive a confirmation email. Per COPPA requirements,
                a minimal audit record will be retained for compliance purposes.
              </p>
              <p style="margin:0;color:#718096;font-size:13px;line-height:1.6;">
                Questions? Contact us at <a href="mailto:privacy@athletemetrics.app" style="color:#3b82f6;">privacy@athletemetrics.app</a>.
              </p>
            </td>
          </tr>
          <tr>
            <td style="padding:20px 40px;background:#f7fafc;text-align:center;">
              <p style="margin:0;color:#a0aec0;font-size:12px;">
                AthleteMetrics | Youth Athlete Performance Platform
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`.trim();

      return await this.sendEmail({
        to: toEmail,
        subject: `Data Deletion Request Received for ${data.athleteName}`,
        html,
        text: `Data Deletion Request Received\n\nWe received your request to delete data for ${data.athleteName}.\nRequest ID: ${data.requestId}\n\nYou will receive a confirmation once the deletion is processed.\nContact: privacy@athletemetrics.app`,
      });
    } catch (error) {
      console.error('[COPPA Email] sendDeletionRequestConfirmation failed:', error);
      return false;
    }
  }

  /**
   * Notify the parent/requester that data deletion has been completed.
   * Includes a summary of what was deleted and the audit trail note.
   */
  async sendDeletionCompletedNotification(
    toEmail: string,
    data: {
      requestId: string;
      deletedCategories: string[];
    }
  ): Promise<boolean> {
    if (!isValidEmail(toEmail)) {
      console.error('[COPPA Email] Invalid email for deletion completed notification');
      return false;
    }

    const requestId = escapeHtml(data.requestId);
    const categoryList = data.deletedCategories
      .map(c => `<li style="color:#4a5568;font-size:14px;line-height:1.8;">${escapeHtml(c)}</li>`)
      .join('');

    try {
      const html = `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><title>Data Deletion Complete</title></head>
<body style="margin:0;padding:0;background:#f7fafc;font-family:Arial,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f7fafc;padding:40px 20px;">
    <tr>
      <td align="center">
        <table width="600" cellpadding="0" cellspacing="0" style="background:#fff;border-radius:8px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,0.08);">
          <tr>
            <td style="padding:32px 40px;background:linear-gradient(135deg,#16a34a,#15803d);">
              <h1 style="margin:0;color:#fff;font-size:22px;">Data Deletion Complete</h1>
              <p style="margin:8px 0 0;color:#bbf7d0;font-size:14px;">AthleteMetrics — Youth Athlete Platform</p>
            </td>
          </tr>
          <tr>
            <td style="padding:32px 40px;">
              <p style="margin:0 0 16px;color:#1a202c;font-size:16px;">Dear Parent or Guardian,</p>
              <p style="margin:0 0 16px;color:#4a5568;font-size:15px;line-height:1.6;">
                The data deletion request <code style="background:#f1f5f9;padding:2px 6px;border-radius:4px;font-size:13px;">${requestId}</code>
                has been completed. The following data categories were deleted:
              </p>
              <ul style="margin:0 0 16px;padding-left:20px;">
                ${categoryList}
              </ul>
              <p style="margin:0 0 16px;color:#4a5568;font-size:14px;line-height:1.6;">
                Per COPPA requirements and FTC guidelines, a minimal audit record has been retained for
                5 years for compliance purposes. This record contains only the fact that a deletion occurred,
                not any performance data.
              </p>
              <p style="margin:0;color:#718096;font-size:13px;line-height:1.6;">
                Questions? Contact us at <a href="mailto:privacy@athletemetrics.app" style="color:#3b82f6;">privacy@athletemetrics.app</a>.
              </p>
            </td>
          </tr>
          <tr>
            <td style="padding:20px 40px;background:#f7fafc;text-align:center;">
              <p style="margin:0;color:#a0aec0;font-size:12px;">
                AthleteMetrics | Youth Athlete Performance Platform
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`.trim();

      return await this.sendEmail({
        to: toEmail,
        subject: 'Data Deletion Complete — AthleteMetrics',
        html,
        text: `Data Deletion Complete\n\nRequest ID: ${data.requestId}\n\nDeleted categories:\n${data.deletedCategories.map(c => `- ${c}`).join('\n')}\n\nA minimal audit record is retained for 5 years per COPPA requirements.\nContact: privacy@athletemetrics.app`,
      });
    } catch (error) {
      console.error('[COPPA Email] sendDeletionCompletedNotification failed:', error);
      return false;
    }
  }

  /**
   * Notify a parent/guardian that their 13-17 year-old child has registered on AthleteMetrics.
   *
   * This is a NOTIFICATION email only — no consent token, no approve/deny flow.
   * It invites the parent to create a free parent account so they can monitor their
   * child's athletic progress and manage their data.
   *
   * Used for athletes aged 13-17 (COPPA does not apply, but we offer optional oversight).
   */
  async sendParentNotification(data: {
    parentEmail: string;
    athleteFirstName: string;
    athleteAge?: number;
  }): Promise<boolean> {
    if (!isValidEmail(data.parentEmail)) {
      console.warn('[Email] Invalid parent email for parent notification — skipping send');
      return false;
    }

    const baseUrl = appUrl();
    const athleteFirstName = escapeHtml(data.athleteFirstName);
    const registrationLink = `${baseUrl}/register?role=parent&email=${encodeURIComponent(data.parentEmail)}`;

    try {
      const html = `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><title>Your child has registered on AthleteMetrics</title></head>
<body style="margin:0;padding:0;background:#f7fafc;font-family:Arial,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f7fafc;padding:40px 20px;">
    <tr>
      <td align="center">
        <table width="600" cellpadding="0" cellspacing="0" style="background:#fff;border-radius:8px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,0.08);">
          <!-- Header -->
          <tr>
            <td style="background:#4f46e5;padding:32px 40px;">
              <h1 style="margin:0;color:#fff;font-size:24px;">AthleteMetrics</h1>
              <p style="margin:8px 0 0;color:#c7d2fe;font-size:14px;">Athlete Performance Tracking</p>
            </td>
          </tr>

          <!-- Body -->
          <tr>
            <td style="padding:40px;">
              <h2 style="margin:0 0 16px;color:#1a202c;font-size:20px;">Your child has registered on AthleteMetrics</h2>

              <p style="margin:0 0 16px;color:#4a5568;font-size:16px;">Dear Parent or Guardian,</p>

              <p style="margin:0 0 16px;color:#4a5568;font-size:16px;line-height:1.6;">
                <strong>${athleteFirstName}</strong> has created an account on AthleteMetrics, an athletic performance
                tracking platform used by coaches, teams, and athletes.
              </p>

              <p style="margin:0 0 16px;color:#4a5568;font-size:16px;line-height:1.6;">
                As a parent or guardian, you can create a free parent account to monitor their athletic progress,
                view measurements, and manage their data.
              </p>

              <!-- CTA Button -->
              <table cellpadding="0" cellspacing="0" style="margin:24px 0;">
                <tr>
                  <td style="background:#4f46e5;border-radius:6px;padding:14px 28px;">
                    <a href="${registrationLink}" style="color:#fff;text-decoration:none;font-size:16px;font-weight:600;">
                      Create Parent Account
                    </a>
                  </td>
                </tr>
              </table>

              <p style="margin:0 0 8px;color:#718096;font-size:14px;line-height:1.6;">
                No action is required. If you do not wish to create a parent account, you can safely ignore this email.
              </p>
              <p style="margin:0;color:#718096;font-size:14px;line-height:1.6;">
                Questions? Contact us at <a href="mailto:privacy@athletemetrics.app" style="color:#4f46e5;">privacy@athletemetrics.app</a>.
              </p>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="background:#f7fafc;padding:24px 40px;border-top:1px solid #e2e8f0;text-align:center;">
              <p style="margin:0;color:#a0aec0;font-size:12px;">
                AthleteMetrics — Athlete Performance Tracking
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`.trim();

      const text =
        `Your child ${athleteFirstName} has registered on AthleteMetrics\n\n` +
        `${athleteFirstName} has created an account on AthleteMetrics, an athletic performance tracking platform.\n\n` +
        `As a parent or guardian, you can create a free parent account to monitor their athletic progress, ` +
        `view measurements, and manage their data.\n\n` +
        `Create your parent account: ${registrationLink}\n\n` +
        `No action is required. If you do not wish to create a parent account, you can safely ignore this email.\n\n` +
        `Questions? Contact us at privacy@athletemetrics.app`;

      return await this.sendEmail({
        to: data.parentEmail,
        subject: `Your child ${athleteFirstName} has registered on AthleteMetrics`,
        html,
        text,
      });
    } catch (error) {
      console.error('[Email] sendParentNotification failed:', error);
      return false;
    }
  }

  // ============================================================================
  // Phase 3 Link-a-Child Emails
  // ============================================================================

  /**
   * Notify coaches/org-admins that a parent has submitted a link request.
   *
   * Sent fire-and-forget after POST /api/parent/link-requests creates the record.
   */
  async sendParentLinkRequestToCoach(data: {
    to: string;
    coachName: string;
    parentName: string;
    childName: string;
  }): Promise<boolean> {
    if (!isValidEmail(data.to)) {
      console.error('[ParentLink Email] Invalid coach email');
      return false;
    }

    const coachName = escapeHtml(data.coachName);
    const parentName = escapeHtml(data.parentName);
    const childName = escapeHtml(data.childName);

    const html = `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><title>Parent Link Request</title></head>
<body style="margin:0;padding:0;background:#f7fafc;font-family:Arial,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f7fafc;padding:40px 20px;">
    <tr>
      <td align="center">
        <table width="600" cellpadding="0" cellspacing="0" style="background:#fff;border-radius:8px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,0.08);">
          <tr>
            <td style="padding:32px 40px;background:linear-gradient(135deg,#4f46e5,#4338ca);">
              <h1 style="margin:0;color:#fff;font-size:22px;">Parent Link Request</h1>
              <p style="margin:8px 0 0;color:#c7d2fe;font-size:14px;">AthleteMetrics — Action Required</p>
            </td>
          </tr>
          <tr>
            <td style="padding:32px 40px;">
              <p style="margin:0 0 16px;color:#1a202c;font-size:16px;">Hi ${coachName},</p>
              <p style="margin:0 0 16px;color:#4a5568;font-size:15px;line-height:1.6;">
                <strong>${parentName}</strong> has requested to link to <strong>${childName}</strong>'s account.
                Please review this request in your dashboard and approve or deny it.
              </p>
              <p style="margin:0;color:#718096;font-size:14px;">
                Log in to AthleteMetrics to review pending parent link requests.
              </p>
            </td>
          </tr>
          <tr>
            <td style="padding:20px 40px;background:#f7fafc;border-radius:0 0 8px 8px;text-align:center;">
              <p style="margin:0;color:#a0aec0;font-size:12px;">AthleteMetrics — Athlete Performance Tracking</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`.trim();

    const text =
      `Hi ${data.coachName},\n\n` +
      `${data.parentName} has requested to link to ${data.childName}'s account. ` +
      `Please review in your dashboard.\n\n` +
      `Log in to AthleteMetrics to approve or deny the request.`;

    return this.sendEmail({
      to: data.to,
      subject: `Parent Link Request for ${data.childName}`,
      html,
      text,
    });
  }

  /**
   * Notify a parent of the outcome (approved or denied) of their link request.
   *
   * Sent fire-and-forget after a coach approves or denies the request.
   */
  async sendParentLinkRequestResult(data: {
    to: string;
    childName: string;
    approved: boolean;
    denialReason?: string;
  }): Promise<boolean> {
    if (!isValidEmail(data.to)) {
      console.error('[ParentLink Email] Invalid parent email for result notification');
      return false;
    }

    const childName = escapeHtml(data.childName);
    const outcomeWord = data.approved ? 'approved' : 'denied';
    const denialReason = data.denialReason ? escapeHtml(data.denialReason) : null;

    const outcomeSection = data.approved
      ? `<p style="margin:0 0 16px;color:#4a5568;font-size:15px;line-height:1.6;">
           Your request has been <strong style="color:#16a34a;">approved</strong>.
           You can now view <strong>${childName}</strong>'s data in your parent dashboard.
         </p>`
      : `<p style="margin:0 0 16px;color:#4a5568;font-size:15px;line-height:1.6;">
           Your request has been <strong style="color:#dc2626;">denied</strong>.
           ${denialReason
             ? `The reason provided was: <em>${denialReason}</em>`
             : 'Please contact your organization for more information.'}
         </p>`;

    const html = `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><title>Link Request ${data.approved ? 'Approved' : 'Denied'}</title></head>
<body style="margin:0;padding:0;background:#f7fafc;font-family:Arial,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f7fafc;padding:40px 20px;">
    <tr>
      <td align="center">
        <table width="600" cellpadding="0" cellspacing="0" style="background:#fff;border-radius:8px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,0.08);">
          <tr>
            <td style="padding:32px 40px;background:linear-gradient(135deg,${data.approved ? '#16a34a,#15803d' : '#dc2626,#b91c1c'});">
              <h1 style="margin:0;color:#fff;font-size:22px;">Link Request ${data.approved ? 'Approved' : 'Denied'}</h1>
              <p style="margin:8px 0 0;color:${data.approved ? '#bbf7d0' : '#fecaca'};font-size:14px;">AthleteMetrics — Parent Dashboard</p>
            </td>
          </tr>
          <tr>
            <td style="padding:32px 40px;">
              <p style="margin:0 0 16px;color:#1a202c;font-size:16px;">Hello,</p>
              <p style="margin:0 0 16px;color:#4a5568;font-size:15px;line-height:1.6;">
                Your request to link to <strong>${childName}</strong>'s account has been reviewed.
              </p>
              ${outcomeSection}
              <p style="margin:16px 0 0;color:#718096;font-size:14px;">
                If you have questions, please contact your organization administrator.
              </p>
            </td>
          </tr>
          <tr>
            <td style="padding:20px 40px;background:#f7fafc;border-radius:0 0 8px 8px;text-align:center;">
              <p style="margin:0;color:#a0aec0;font-size:12px;">AthleteMetrics — Athlete Performance Tracking</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`.trim();

    const approvedText = data.approved
      ? `Your request has been approved. You can now view ${data.childName}'s data in your parent dashboard.`
      : `Your request has been denied. ${data.denialReason ? `Reason: ${data.denialReason}` : 'Please contact your organization for more information.'}`;

    const text =
      `Link request ${outcomeWord} for ${data.childName}\n\n` +
      `Your request to link to ${data.childName}'s account has been reviewed.\n\n` +
      approvedText;

    return this.sendEmail({
      to: data.to,
      subject: `Link request ${outcomeWord} for ${data.childName}`,
      html,
      text,
    });
  }
}

// Export singleton instance
export const emailService = new EmailService();
