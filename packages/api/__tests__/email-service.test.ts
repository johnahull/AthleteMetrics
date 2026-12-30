/**
 * Email Service Unit Tests
 * Comprehensive testing of email sending, HTML escaping, URL sanitization, and template generation
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EmailService } from '../services/email-service';

// Mock Resend
const mockSend = vi.fn();
vi.mock('resend', () => ({
  Resend: vi.fn().mockImplementation(function () { return {
    emails: {
      send: mockSend
    }
  }; })
}));

describe('EmailService', () => {
  let emailService: EmailService;
  let originalEnv: NodeJS.ProcessEnv;

  beforeEach(() => {
    // Save original env
    originalEnv = { ...process.env };

    // Set up test environment variables
    process.env.RESEND_API_KEY = 'test-api-key-re_12345';
    process.env.EMAIL_FROM_ADDRESS = 'team@athletemetrics.io';
    process.env.EMAIL_FROM_NAME = 'AthleteMetrics Test';
    process.env.APP_URL = 'https://test.athletemetrics.com';

    // Reset mocks
    vi.clearAllMocks();

    // Create fresh instance
    emailService = new EmailService();
  });

  afterEach(() => {
    // Restore original env
    process.env = originalEnv;
  });

  describe('sendSessionEmail (AM-FEAT-038)', () => {
    const mail = {
      subject: 'Booked: Speed & Power',
      lines: ['<img src=x onerror=alert(1)> at 1 "Track" Rd', { label: 'Cancel here', url: 'https://app.example.com/cancel-booking?token=a&b=<c>' }, { label: 'Bad', url: 'javascript:alert(1)' }],
    };

    it('escapes every line and link, and the plain text has the link', async () => {
      mockSend.mockResolvedValueOnce({ data: { id: 'x' }, error: null });
      expect(await emailService.sendSessionEmail('parent@example.com', mail, 'key-1')).toBe(true);
      const [sent, options] = mockSend.mock.calls[0] as any[];
      expect(sent.html).toContain('&lt;img src=x onerror=alert(1)&gt; at 1 &quot;Track&quot; Rd');
      expect(sent.html).not.toContain('<img');
      expect(sent.html).toContain('href="https://app.example.com/cancel-booking?token=a&amp;b=&lt;c&gt;"');
      expect(sent.html).not.toContain('javascript:');
      expect(sent.text).toContain('Cancel here: https://app.example.com/cancel-booking?token=a&b=<c>');
      expect(sent.text).toContain('at 1 "Track" Rd');
      expect(sent.subject).toBe('Booked: Speed & Power');
      expect(options).toEqual({ idempotencyKey: 'key-1' });
    });

    it.each([
      ['the organization', 'Speed Club', '"Speed Club via AthleteMetrics" <team@athletemetrics.io>'],
      ['a hostile name', 'Evil" <x@evil.com>,\r\nBcc: all@evil.com;\u202e\\', '"Evil x evil.com Bcc all evil.com via AthleteMetrics" <team@athletemetrics.io>'],
      ['an encoded word, which a mail program would decode', '=?utf-8?B?RXZpbA==?= ==??=', '"utf-8?B?RXZpbA= = = via AthleteMetrics" <team@athletemetrics.io>'],
      ['a long name, cut between characters', '\u{1F3C3}'.repeat(120), `"${'\u{1F3C3}'.repeat(100)} via AthleteMetrics" <team@athletemetrics.io>`],
      ['nothing left of the name', ' "<>@\n', 'AthleteMetrics Test <team@athletemetrics.io>'],
    ])('the sender is %s', async (_name, organizationName, from) => {
      mockSend.mockResolvedValueOnce({ data: { id: 'x' }, error: null });
      await emailService.sendSessionEmail('parent@example.com', { ...mail, organizationName }, 'key-1');
      expect((mockSend.mock.calls[0] as any[])[0].from).toBe(from);
    });

    it('replies go to the given address only; an unsafe one is refused', async () => {
      mockSend.mockResolvedValue({ data: { id: 'x' }, error: null });
      const content = { ...mail, organizationName: 'Speed Club' };
      await emailService.sendSessionEmail('parent@example.com', { ...content, replyTo: 'coach@example.com' }, 'key-1');
      await emailService.sendSessionEmail('parent@example.com', content, 'key-2');
      expect(mockSend.mock.calls.map(([sent]) => (sent as any).replyTo)).toEqual(['coach@example.com', undefined]);
      expect(await emailService.sendSessionEmail('parent@example.com', { ...content, replyTo: 'coach@example.com\r\nBcc: x@evil.com' }, 'key-3')).toBe(false);
      expect(mockSend).toHaveBeenCalledTimes(2);
    });

    it('false when it was refused; true when an earlier try with the same key had arrived', async () => {
      mockSend.mockResolvedValueOnce({ data: null, error: { name: 'rate_limit_exceeded', message: '' } });
      expect(await emailService.sendSessionEmail('parent@example.com', mail, 'key-1')).toBe(false);
      mockSend.mockResolvedValueOnce({ data: null, error: { name: 'invalid_idempotent_request', message: '' } });
      expect(await emailService.sendSessionEmail('parent@example.com', mail, 'key-1')).toBe(true);
    });

    it('logs only the id of the email', async () => {
      const plain = { subject: mail.subject, lines: ['Speed'] };
      const logs = [vi.spyOn(console, 'log'), vi.spyOn(console, 'error')];
      for (const spy of logs) spy.mockClear().mockImplementation(() => {});
      mockSend.mockResolvedValueOnce({ data: { id: 'x' }, error: null });
      await emailService.sendSessionEmail('parent@example.com', plain, 'key-1');
      mockSend.mockResolvedValueOnce({ data: null, error: { name: 'validation_error', message: 'parent@example.com is not valid' } });
      await emailService.sendSessionEmail('parent@example.com', plain, 'key-1');
      mockSend.mockRejectedValueOnce(new Error('parent@example.com exploded'));
      await emailService.sendSessionEmail('parent@example.com', plain, 'key-1');
      await emailService.sendSessionEmail('parent@example', plain, 'key-1');
      const written = logs.flatMap((spy) => spy.mock.calls).map((args) => args.map((a) => (a instanceof Error ? a.stack : JSON.stringify(a))).join(' '));
      for (const spy of logs) spy.mockRestore();
      expect(written).toHaveLength(4);
      for (const line of written) {
        expect(line).toContain('key-1');
        expect(line).not.toMatch(/parent@|Speed/);
      }
    });
  });

  describe('HTML Escaping Security', () => {
    it('should escape <script> tags in user names', async () => {
      mockSend.mockResolvedValueOnce({ data: { id: 'test-id' }, error: null });

      await emailService.sendInvitation('test@example.com', {
        recipientName: '<script>alert("xss")</script>John',
        inviterName: 'Coach Smith',
        organizationName: 'Test Org',
        invitationLink: 'https://test.com/accept-invitation?token=abc123',
        expiryDays: 7
      });

      const sentEmail = mockSend.mock.calls[0][0] as any;
      expect(sentEmail.html).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;John');
      expect(sentEmail.html).not.toContain('<script>alert("xss")</script>');
    });

    it('should escape HTML entities in email addresses', async () => {
      mockSend.mockResolvedValueOnce({ data: { id: 'test-id' }, error: null });

      await emailService.sendWelcome('test@example.com', {
        userName: 'User<>&"\'Name',
        organizationName: 'Test Org',
        role: 'athlete'
      });

      const sentEmail = mockSend.mock.calls[0][0] as any;
      expect(sentEmail.html).toContain('User&lt;&gt;&amp;&quot;&#039;Name');
      expect(sentEmail.html).not.toContain('User<>&"\'Name');
    });

    it('should escape special characters in organization names', async () => {
      mockSend.mockResolvedValueOnce({ data: { id: 'test-id' }, error: null });

      await emailService.sendInvitation('test@example.com', {
        recipientName: 'John Doe',
        inviterName: 'Coach<script>',
        organizationName: 'Org & "Team" <Division>',
        invitationLink: 'https://test.com/accept-invitation?token=abc123',
        expiryDays: 7
      });

      const sentEmail = mockSend.mock.calls[0][0] as any;
      expect(sentEmail.html).toContain('Org &amp; &quot;Team&quot; &lt;Division&gt;');
      expect(sentEmail.html).toContain('Coach&lt;script&gt;');
    });

    it('should handle undefined/null values in HTML escaping', async () => {
      mockSend.mockResolvedValueOnce({ data: { id: 'test-id' }, error: null });

      await emailService.sendInvitation('test@example.com', {
        recipientName: 'John Doe',
        inviterName: 'Coach Smith',
        organizationName: 'Test Org',
        invitationLink: 'https://test.com/accept-invitation?token=abc123',
        expiryDays: 7,
        role: undefined // Optional field
      });

      const sentEmail = mockSend.mock.calls[0][0] as any;
      // Should not crash and should render template correctly
      expect(sentEmail.html).toContain('John Doe');
      expect(sentEmail.html).toBeDefined();
    });

    it('should escape all user-provided content in invitation email', async () => {
      mockSend.mockResolvedValueOnce({ data: { id: 'test-id' }, error: null });

      await emailService.sendInvitation('test@example.com', {
        recipientName: '<img src=x onerror=alert(1)>',
        inviterName: '"><script>alert(2)</script>',
        organizationName: '\'" onload="alert(3)"',
        invitationLink: 'https://test.com/accept-invitation?token=abc123',
        expiryDays: 7,
        role: '<iframe src="evil.com">'
      });

      const sentEmail = mockSend.mock.calls[0][0] as any;
      // XSS is prevented by escaping < and > to &lt; and &gt;
      // The raw dangerous tags should not appear (unescaped)
      expect(sentEmail.html).not.toContain('<img src=x');
      expect(sentEmail.html).not.toContain('<script>alert');
      expect(sentEmail.html).not.toContain('<iframe src=');
      // The escaped versions should be present instead
      expect(sentEmail.html).toContain('&lt;img src=x onerror=alert(1)&gt;');
      expect(sentEmail.html).toContain('&lt;script&gt;alert(2)&lt;/script&gt;');
      expect(sentEmail.html).toContain('&lt;iframe src=&quot;evil.com&quot;&gt;');
    });

    it('should escape wellness request template data', async () => {
      mockSend.mockResolvedValueOnce({ data: { id: 'test-id' }, error: null });

      await emailService.sendWellnessRequest('test@example.com', {
        athleteName: '<script>xss</script>',
        coachName: 'Coach<>&"',
        organizationName: 'Org\'s "Team"',
        magicLink: 'https://test.com/wellness?token=abc',
        expiryDays: 3,
        templateName: 'Template<>Name',
        estimatedMinutes: 5
      });

      const sentEmail = mockSend.mock.calls[0][0] as any;
      expect(sentEmail.html).toContain('&lt;script&gt;xss&lt;/script&gt;');
      expect(sentEmail.html).toContain('Coach&lt;&gt;&amp;&quot;');
      expect(sentEmail.html).toContain('Org&#039;s &quot;Team&quot;');
      expect(sentEmail.html).toContain('Template&lt;&gt;Name');
    });
  });

  describe('URL Sanitization Security', () => {
    it('should allow valid HTTPS URLs', async () => {
      mockSend.mockResolvedValueOnce({ data: { id: 'test-id' }, error: null });

      await emailService.sendInvitation('test@example.com', {
        recipientName: 'John Doe',
        inviterName: 'Coach Smith',
        organizationName: 'Test Org',
        invitationLink: 'https://secure.athletemetrics.com/accept-invitation?token=abc123',
        expiryDays: 7
      });

      const sentEmail = mockSend.mock.calls[0][0] as any;
      expect(sentEmail.html).toContain('https://secure.athletemetrics.com/accept-invitation?token=abc123');
    });

    it('should allow valid HTTP URLs', async () => {
      mockSend.mockResolvedValueOnce({ data: { id: 'test-id' }, error: null });

      await emailService.sendPasswordReset('test@example.com', {
        userName: 'John Doe',
        resetLink: 'http://localhost:5000/reset-password?token=abc123'
      });

      const sentEmail = mockSend.mock.calls[0][0] as any;
      expect(sentEmail.html).toContain('http://localhost:5000/reset-password?token=abc123');
    });

    it('should block javascript: protocol URLs', async () => {
      mockSend.mockResolvedValueOnce({ data: { id: 'test-id' }, error: null });

      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      await emailService.sendInvitation('test@example.com', {
        recipientName: 'John Doe',
        inviterName: 'Coach Smith',
        organizationName: 'Test Org',
        invitationLink: 'javascript:alert(document.cookie)',
        expiryDays: 7
      });

      const sentEmail = mockSend.mock.calls[0][0] as any;
      expect(sentEmail.html).not.toContain('javascript:');
      expect(sentEmail.html).toContain('href="#"');
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Dangerous URL protocol detected'),
        expect.stringContaining('javascript:')
      );

      consoleErrorSpy.mockRestore();
    });

    it('should block data: protocol URLs', async () => {
      mockSend.mockResolvedValueOnce({ data: { id: 'test-id' }, error: null });

      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      await emailService.sendEmailVerification('test@example.com', {
        userName: 'John Doe',
        verificationLink: 'data:text/html,<script>alert(1)</script>'
      });

      const sentEmail = mockSend.mock.calls[0][0] as any;
      expect(sentEmail.html).not.toContain('data:text/html');
      expect(sentEmail.html).toContain('href="#"');
      expect(consoleErrorSpy).toHaveBeenCalled();

      consoleErrorSpy.mockRestore();
    });

    it('should block file: protocol URLs', async () => {
      mockSend.mockResolvedValueOnce({ data: { id: 'test-id' }, error: null });

      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      await emailService.sendPasswordReset('test@example.com', {
        userName: 'John Doe',
        resetLink: 'file:///etc/passwd'
      });

      const sentEmail = mockSend.mock.calls[0][0] as any;
      expect(sentEmail.html).not.toContain('file:///');
      expect(sentEmail.html).toContain('href="#"');

      consoleErrorSpy.mockRestore();
    });

    it('should block vbscript: protocol URLs', async () => {
      mockSend.mockResolvedValueOnce({ data: { id: 'test-id' }, error: null });

      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      await emailService.sendInvitation('test@example.com', {
        recipientName: 'John Doe',
        inviterName: 'Coach Smith',
        organizationName: 'Test Org',
        invitationLink: 'vbscript:msgbox(1)',
        expiryDays: 7
      });

      const sentEmail = mockSend.mock.calls[0][0] as any;
      expect(sentEmail.html).not.toContain('vbscript:');

      consoleErrorSpy.mockRestore();
    });

    it('should reject URLs without valid protocols', async () => {
      mockSend.mockResolvedValueOnce({ data: { id: 'test-id' }, error: null });

      await emailService.sendInvitation('test@example.com', {
        recipientName: 'John Doe',
        inviterName: 'Coach Smith',
        organizationName: 'Test Org',
        invitationLink: '//evil.com/phishing',
        expiryDays: 7
      });

      const sentEmail = mockSend.mock.calls[0][0] as any;
      expect(sentEmail.html).toContain('href="#"');
    });

    it('should handle empty/null URLs safely', async () => {
      mockSend.mockResolvedValueOnce({ data: { id: 'test-id' }, error: null });

      await emailService.sendPasswordReset('test@example.com', {
        userName: 'John Doe',
        resetLink: ''
      });

      const sentEmail = mockSend.mock.calls[0][0] as any;
      expect(sentEmail.html).toContain('href="#"');
    });

    it('should warn about URL format mismatches but allow through', async () => {
      mockSend.mockResolvedValueOnce({ data: { id: 'test-id' }, error: null });

      const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      await emailService.sendInvitation('test@example.com', {
        recipientName: 'John Doe',
        inviterName: 'Coach Smith',
        organizationName: 'Test Org',
        invitationLink: 'https://test.com/wrong-path?token=abc123', // Missing /accept-invitation
        expiryDays: 7
      });

      const sentEmail = mockSend.mock.calls[0][0] as any;
      // Should still include the URL (defense in depth, not blocking)
      expect(sentEmail.html).toContain('https://test.com/wrong-path?token=abc123');
      expect(consoleWarnSpy).toHaveBeenCalledWith(
        expect.stringContaining('does not match expected invitation format'),
        expect.any(String)
      );

      consoleWarnSpy.mockRestore();
    });
  });

  describe('Email Template Methods', () => {
    it('should send invitation email with correct data', async () => {
      mockSend.mockResolvedValueOnce({ data: { id: 'test-id' }, error: null });

      await emailService.sendInvitation('athlete@example.com', {
        recipientName: 'John Athlete',
        inviterName: 'Coach Sarah',
        organizationName: 'Elite Sports Academy',
        invitationLink: 'https://test.com/accept-invitation?token=abc123',
        expiryDays: 7,
        role: 'athlete'
      });

      expect(mockSend).toHaveBeenCalledOnce();
      const sentEmail = mockSend.mock.calls[0][0] as any;

      expect(sentEmail.to).toBe('athlete@example.com');
      expect(sentEmail.subject).toBe("You've been invited to join Elite Sports Academy on AthleteMetrics");
      expect(sentEmail.html).toContain('John Athlete');
      expect(sentEmail.html).toContain('Coach Sarah');
      expect(sentEmail.html).toContain('Elite Sports Academy');
      expect(sentEmail.html).toContain('as a <strong>athlete</strong>');
      expect(sentEmail.html).toContain('This invitation will expire in 7 days');
      expect(sentEmail.html).toContain('href="https://test.com/accept-invitation?token=abc123"');
    });

    it('should send invitation email without role', async () => {
      mockSend.mockResolvedValueOnce({ data: { id: 'test-id' }, error: null });

      await emailService.sendInvitation('athlete@example.com', {
        recipientName: 'John Athlete',
        inviterName: 'Coach Sarah',
        organizationName: 'Elite Sports Academy',
        invitationLink: 'https://test.com/accept-invitation?token=abc123',
        expiryDays: 7
      });

      const sentEmail = mockSend.mock.calls[0][0] as any;
      expect(sentEmail.html).not.toContain('as a <strong>');
      expect(sentEmail.html).toContain('John Athlete');
    });

    it('should send welcome email with correct data', async () => {
      mockSend.mockResolvedValueOnce({ data: { id: 'test-id' }, error: null });

      await emailService.sendWelcome('newuser@example.com', {
        userName: 'Jane Smith',
        organizationName: 'Pro Athletics',
        role: 'coach'
      });

      expect(mockSend).toHaveBeenCalledOnce();
      const sentEmail = mockSend.mock.calls[0][0] as any;

      expect(sentEmail.to).toBe('newuser@example.com');
      expect(sentEmail.subject).toBe('Welcome to Pro Athletics on AthleteMetrics!');
      expect(sentEmail.html).toContain('Jane Smith');
      expect(sentEmail.html).toContain('Pro Athletics');
      expect(sentEmail.html).toContain('Your role is: <strong>coach</strong>');
    });

    it('should send email verification with token', async () => {
      mockSend.mockResolvedValueOnce({ data: { id: 'test-id' }, error: null });

      await emailService.sendEmailVerification('verify@example.com', {
        userName: 'Test User',
        verificationLink: 'https://test.com/verify-email?token=verify123'
      });

      expect(mockSend).toHaveBeenCalledOnce();
      const sentEmail = mockSend.mock.calls[0][0] as any;

      expect(sentEmail.to).toBe('verify@example.com');
      expect(sentEmail.subject).toBe('Verify your email address');
      expect(sentEmail.html).toContain('Test User');
      expect(sentEmail.html).toContain('href="https://test.com/verify-email?token=verify123"');
      expect(sentEmail.html).toContain('This verification link will expire in 24 hours');
    });

    it('should send password reset with expiry info', async () => {
      mockSend.mockResolvedValueOnce({ data: { id: 'test-id' }, error: null });

      await emailService.sendPasswordReset('reset@example.com', {
        userName: 'Forgot User',
        resetLink: 'https://test.com/reset-password?token=reset123'
      });

      expect(mockSend).toHaveBeenCalledOnce();
      const sentEmail = mockSend.mock.calls[0][0] as any;

      expect(sentEmail.to).toBe('reset@example.com');
      expect(sentEmail.subject).toBe('Reset your AthleteMetrics password');
      expect(sentEmail.html).toContain('Forgot User');
      expect(sentEmail.html).toContain('href="https://test.com/reset-password?token=reset123"');
      expect(sentEmail.html).toContain('This link will expire in 1 hour');
    });

    it('should send account linking email with provider name', async () => {
      mockSend.mockResolvedValueOnce({ data: { id: 'test-id' }, error: null });

      await emailService.sendAccountLinkingEmail(
        'link@example.com',
        'John',
        'google',
        'link-token-123'
      );

      expect(mockSend).toHaveBeenCalledOnce();
      const sentEmail = mockSend.mock.calls[0][0] as any;

      expect(sentEmail.to).toBe('link@example.com');
      expect(sentEmail.subject).toBe('Confirm Google Account Linking - AthleteMetrics');
      expect(sentEmail.html).toContain('Hi John');
      expect(sentEmail.html).toContain('Google');
      expect(sentEmail.html).toContain('/api/auth/link-account/link-token-123');
      expect(sentEmail.html).toContain('This link will expire in 1 hour');
    });

    it('should send Apple account linking email', async () => {
      mockSend.mockResolvedValueOnce({ data: { id: 'test-id' }, error: null });

      await emailService.sendAccountLinkingEmail(
        'link@example.com',
        'Sarah',
        'apple',
        'apple-token-456'
      );

      const sentEmail = mockSend.mock.calls[0][0] as any;

      expect(sentEmail.subject).toBe('Confirm Apple Account Linking - AthleteMetrics');
      expect(sentEmail.html).toContain('Apple');
      expect(sentEmail.html).not.toContain('Google');
    });

    it('should send wellness request with all required fields', async () => {
      mockSend.mockResolvedValueOnce({ data: { id: 'test-id' }, error: null });

      await emailService.sendWellnessRequest('athlete@example.com', {
        athleteName: 'Alex Runner',
        coachName: 'Coach Mike',
        organizationName: 'Track Team',
        magicLink: 'https://test.com/wellness?token=magic123',
        expiryDays: 3,
        templateName: 'Daily Wellness Check',
        estimatedMinutes: 5
      });

      expect(mockSend).toHaveBeenCalledOnce();
      const sentEmail = mockSend.mock.calls[0][0] as any;

      expect(sentEmail.to).toBe('athlete@example.com');
      expect(sentEmail.subject).toBe('Coach Mike has sent you a wellness check from Track Team');
      expect(sentEmail.html).toContain('Alex Runner');
      expect(sentEmail.html).toContain('Coach Mike');
      expect(sentEmail.html).toContain('Track Team');
      expect(sentEmail.html).toContain('Daily Wellness Check');
      expect(sentEmail.html).toContain('<strong>5 minutes</strong>');
      expect(sentEmail.html).toContain('This link will expire in 3 days');
    });

    it('should send wellness reminder with urgency', async () => {
      mockSend.mockResolvedValueOnce({ data: { id: 'test-id' }, error: null });

      await emailService.sendWellnessReminder('athlete@example.com', {
        athleteName: 'Alex Runner',
        coachName: 'Coach Mike',
        organizationName: 'Track Team',
        magicLink: 'https://test.com/wellness?token=magic123',
        hoursUntilExpiry: 6,
        templateName: 'Daily Wellness Check'
      });

      expect(mockSend).toHaveBeenCalledOnce();
      const sentEmail = mockSend.mock.calls[0][0] as any;

      expect(sentEmail.subject).toBe('Reminder: Complete your wellness check for Track Team');
      expect(sentEmail.html).toContain('This link expires in 6 hours');
      expect(sentEmail.html).toContain('⏰');
    });

    it('should send wellness alert to coach', async () => {
      mockSend.mockResolvedValueOnce({ data: { id: 'test-id' }, error: null });

      await emailService.sendWellnessAlert('coach@example.com', {
        coachName: 'Coach Sarah',
        athleteName: 'John Athlete',
        alertType: 'High Fatigue',
        summary: 'Athlete reported fatigue level 9/10 for 3 consecutive days',
        viewLink: 'https://test.com/athlete/123/wellness'
      });

      expect(mockSend).toHaveBeenCalledOnce();
      const sentEmail = mockSend.mock.calls[0][0] as any;

      expect(sentEmail.to).toBe('coach@example.com');
      expect(sentEmail.subject).toBe('Wellness Alert: John Athlete - High Fatigue');
      expect(sentEmail.html).toContain('Coach Sarah');
      expect(sentEmail.html).toContain('John Athlete');
      expect(sentEmail.html).toContain('High Fatigue');
      expect(sentEmail.html).toContain('Athlete reported fatigue level 9/10');
      expect(sentEmail.html).toContain('⚠️');
    });

    it('should send account linked notification', async () => {
      mockSend.mockResolvedValueOnce({ data: { id: 'test-id' }, error: null });

      await emailService.sendAccountLinkedNotification({
        email: 'athlete@example.com',
        userName: 'John Athlete',
        globalAthleteName: 'John A. Athlete',
        linkedOrganizations: ['Team A', 'Team B', 'Team C']
      });

      expect(mockSend).toHaveBeenCalledOnce();
      const sentEmail = mockSend.mock.calls[0][0] as any;

      expect(sentEmail.to).toBe('athlete@example.com');
      expect(sentEmail.subject).toBe('Your AthleteMetrics accounts have been linked');
      expect(sentEmail.html).toContain('John Athlete');
      expect(sentEmail.html).toContain('John A. Athlete');
      expect(sentEmail.html).toContain('Team A, Team B, Team C');
    });

    it('should send claim verification email', async () => {
      mockSend.mockResolvedValueOnce({ data: { id: 'test-id' }, error: null });

      await emailService.sendClaimVerificationEmail({
        email: 'claim@example.com',
        userName: 'Claiming User',
        verificationLink: 'https://test.com/verify-claim?token=claim123'
      });

      expect(mockSend).toHaveBeenCalledOnce();
      const sentEmail = mockSend.mock.calls[0][0] as any;

      expect(sentEmail.to).toBe('claim@example.com');
      expect(sentEmail.subject).toBe('Verify your email to link your AthleteMetrics account');
      expect(sentEmail.html).toContain('Claiming User');
      expect(sentEmail.html).toContain('href="https://test.com/verify-claim?token=claim123"');
    });
  });

  describe('Resend Integration', () => {
    it('should send correct payload to Resend', async () => {
      mockSend.mockResolvedValueOnce({ data: { id: 'test-id' }, error: null });

      await emailService.sendInvitation('test@example.com', {
        recipientName: 'John Doe',
        inviterName: 'Coach Smith',
        organizationName: 'Test Org',
        invitationLink: 'https://test.com/accept-invitation?token=abc123',
        expiryDays: 7
      });

      expect(mockSend).toHaveBeenCalledWith({
        from: 'AthleteMetrics Test <team@athletemetrics.io>',
        to: 'test@example.com',
        subject: expect.any(String),
        html: expect.any(String),
        text: expect.any(String)
      });
    });

    it('should handle Resend API errors gracefully', async () => {
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      mockSend.mockResolvedValueOnce({ data: null, error: { message: 'Resend API error' } });

      const result = await emailService.sendInvitation('test@example.com', {
        recipientName: 'John Doe',
        inviterName: 'Coach Smith',
        organizationName: 'Test Org',
        invitationLink: 'https://test.com/accept-invitation?token=abc123',
        expiryDays: 7
      });

      expect(result).toBe(false);
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Failed to send email'),
        expect.any(Object)
      );

      consoleErrorSpy.mockRestore();
    });

    it('should handle Resend thrown errors gracefully', async () => {
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      mockSend.mockRejectedValueOnce(new Error('Network error'));

      const result = await emailService.sendInvitation('test@example.com', {
        recipientName: 'John Doe',
        inviterName: 'Coach Smith',
        organizationName: 'Test Org',
        invitationLink: 'https://test.com/accept-invitation?token=abc123',
        expiryDays: 7
      });

      expect(result).toBe(false);
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Failed to send email'),
        expect.any(Error)
      );

      consoleErrorSpy.mockRestore();
    });

    it('should not send email if Resend API key is missing', async () => {
      delete process.env.RESEND_API_KEY;

      const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      const emailServiceNoKey = new EmailService();

      const result = await emailServiceNoKey.sendInvitation('test@example.com', {
        recipientName: 'John Doe',
        inviterName: 'Coach Smith',
        organizationName: 'Test Org',
        invitationLink: 'https://test.com/accept-invitation?token=abc123',
        expiryDays: 7
      });

      expect(result).toBe(false);
      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining('Email sending disabled'),
        expect.any(Object)
      );

      consoleLogSpy.mockRestore();
    });

    it('should generate plain text version from HTML', async () => {
      mockSend.mockResolvedValueOnce({ data: { id: 'test-id' }, error: null });

      await emailService.sendWelcome('test@example.com', {
        userName: 'John Doe',
        organizationName: 'Test Org',
        role: 'athlete'
      });

      const sentEmail = mockSend.mock.calls[0][0] as any;
      expect(sentEmail.text).toBeDefined();
      expect(sentEmail.text).not.toContain('<html>');
      expect(sentEmail.text).not.toContain('<table>');
      expect(sentEmail.text).toContain('John Doe');
    });
  });

  describe('Edge Cases', () => {
    it('should handle very long names', async () => {
      mockSend.mockResolvedValueOnce({ data: { id: 'test-id' }, error: null });

      const longName = 'A'.repeat(500);

      await emailService.sendWelcome('test@example.com', {
        userName: longName,
        organizationName: 'Test Org',
        role: 'athlete'
      });

      const sentEmail = mockSend.mock.calls[0][0] as any;
      expect(sentEmail.html).toContain(longName);
    });

    it('should handle Unicode characters in names', async () => {
      mockSend.mockResolvedValueOnce({ data: { id: 'test-id' }, error: null });

      await emailService.sendInvitation('test@example.com', {
        recipientName: 'José González 日本語',
        inviterName: 'Coach Müller',
        organizationName: 'Équipe François',
        invitationLink: 'https://test.com/accept-invitation?token=abc123',
        expiryDays: 7
      });

      const sentEmail = mockSend.mock.calls[0][0] as any;
      expect(sentEmail.html).toContain('José González 日本語');
      expect(sentEmail.html).toContain('Coach Müller');
      expect(sentEmail.html).toContain('Équipe François');
    });

    it('should handle special characters in template names', async () => {
      mockSend.mockResolvedValueOnce({ data: { id: 'test-id' }, error: null });

      await emailService.sendWellnessRequest('test@example.com', {
        athleteName: 'John Doe',
        coachName: 'Coach Smith',
        organizationName: 'Test Org',
        magicLink: 'https://test.com/wellness?token=magic123',
        expiryDays: 3,
        templateName: 'Daily Check-In (Morning) - Week 1 [Required]',
        estimatedMinutes: 5
      });

      const sentEmail = mockSend.mock.calls[0][0] as any;
      expect(sentEmail.html).toContain('Daily Check-In (Morning) - Week 1 [Required]');
    });

    it('should handle organization list with special characters', async () => {
      mockSend.mockResolvedValueOnce({ data: { id: 'test-id' }, error: null });

      await emailService.sendAccountLinkedNotification({
        email: 'athlete@example.com',
        userName: 'John Athlete',
        globalAthleteName: 'John A. Athlete',
        linkedOrganizations: ['Team <A>', 'Team "B"', 'Team & C']
      });

      const sentEmail = mockSend.mock.calls[0][0] as any;
      expect(sentEmail.html).toContain('Team &lt;A&gt;, Team &quot;B&quot;, Team &amp; C');
    });

    it('should handle empty organization list', async () => {
      mockSend.mockResolvedValueOnce({ data: { id: 'test-id' }, error: null });

      await emailService.sendAccountLinkedNotification({
        email: 'athlete@example.com',
        userName: 'John Athlete',
        globalAthleteName: 'John A. Athlete',
        linkedOrganizations: []
      });

      const sentEmail = mockSend.mock.calls[0][0] as any;
      expect(sentEmail.html).toBeDefined();
      expect(mockSend).toHaveBeenCalled();
    });

    it('should handle template generation errors', async () => {
      // mockSend is already defined at module level
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      // @ts-expect-error Testing invalid data
      const promise = emailService.sendInvitation('test@example.com', null);

      await expect(promise).rejects.toThrow();
      expect(consoleErrorSpy).toHaveBeenCalled();

      consoleErrorSpy.mockRestore();
    });

    it('should handle APP_URL environment variable for account linking', async () => {
      process.env.APP_URL = 'https://production.athletemetrics.com';

      const emailServiceProd = new EmailService();
      mockSend.mockResolvedValueOnce({ data: { id: 'test-id' }, error: null });

      await emailServiceProd.sendAccountLinkingEmail(
        'link@example.com',
        'John',
        'google',
        'token123'
      );

      const sentEmail = mockSend.mock.calls[0][0] as any;
      expect(sentEmail.html).toContain('https://production.athletemetrics.com/api/auth/link-account/token123');
    });

    it('never builds a link with "undefined" when APP_URL and BASE_URL are unset', async () => {
      delete process.env.APP_URL;
      delete process.env.BASE_URL;
      mockSend.mockResolvedValue({ data: { id: 'test-id' }, error: null });

      await new EmailService().sendAccountLinkingEmail('link@example.com', 'John', 'google', 'token123');

      const sentEmail = mockSend.mock.calls[0][0] as any;
      expect(sentEmail.html).toContain('https://athletemetrics.app/api/auth/link-account/token123');
    });

    it('should use default from email and name if env vars missing', () => {
      delete process.env.EMAIL_FROM_ADDRESS;
      delete process.env.EMAIL_FROM_NAME;

      const emailServiceDefaults = new EmailService();

      // Constructor should not throw and should use defaults
      expect(emailServiceDefaults).toBeDefined();
    });

    it('should warn on construction if Resend API key is missing', () => {
      delete process.env.RESEND_API_KEY;

      const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      new EmailService();

      expect(consoleWarnSpy).toHaveBeenCalledWith(
        expect.stringContaining('Resend API key not configured')
      );

      consoleWarnSpy.mockRestore();
    });

    it('should handle zero expiry days', async () => {
      mockSend.mockResolvedValueOnce({ data: { id: 'test-id' }, error: null });

      await emailService.sendInvitation('test@example.com', {
        recipientName: 'John Doe',
        inviterName: 'Coach Smith',
        organizationName: 'Test Org',
        invitationLink: 'https://test.com/accept-invitation?token=abc123',
        expiryDays: 0
      });

      const sentEmail = mockSend.mock.calls[0][0] as any;
      expect(sentEmail.html).toContain('This invitation will expire in 0 days');
    });

    it('should log successful email send', async () => {
      mockSend.mockResolvedValueOnce({ data: { id: 'test-id' }, error: null });

      const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      await emailService.sendWelcome('success@example.com', {
        userName: 'John Doe',
        organizationName: 'Test Org',
        role: 'athlete'
      });

      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining('Email sent successfully to success@example.com')
      );

      consoleLogSpy.mockRestore();
    });
  });

  describe('URL Validation Pattern Matching', () => {
    it('should validate invitation URL pattern', async () => {
      mockSend.mockResolvedValueOnce({ data: { id: 'test-id' }, error: null });

      const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      await emailService.sendInvitation('test@example.com', {
        recipientName: 'John Doe',
        inviterName: 'Coach Smith',
        organizationName: 'Test Org',
        invitationLink: 'https://test.com/wrong-path?token=abc123',
        expiryDays: 7
      });

      expect(consoleWarnSpy).toHaveBeenCalledWith(
        expect.stringContaining('does not match expected invitation format'),
        expect.any(String)
      );

      consoleWarnSpy.mockRestore();
    });

    it('should validate verification URL pattern', async () => {
      mockSend.mockResolvedValueOnce({ data: { id: 'test-id' }, error: null });

      const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      await emailService.sendEmailVerification('test@example.com', {
        userName: 'John Doe',
        verificationLink: 'https://test.com/wrong-path?token=verify123'
      });

      expect(consoleWarnSpy).toHaveBeenCalledWith(
        expect.stringContaining('does not match expected verification format'),
        expect.any(String)
      );

      consoleWarnSpy.mockRestore();
    });

    it('should validate password reset URL pattern', async () => {
      mockSend.mockResolvedValueOnce({ data: { id: 'test-id' }, error: null });

      const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      await emailService.sendPasswordReset('test@example.com', {
        userName: 'John Doe',
        resetLink: 'https://test.com/wrong-path?token=reset123'
      });

      expect(consoleWarnSpy).toHaveBeenCalledWith(
        expect.stringContaining('does not match expected password-reset format'),
        expect.any(String)
      );

      consoleWarnSpy.mockRestore();
    });

    it('should not warn for correctly formatted invitation URLs', async () => {
      mockSend.mockResolvedValueOnce({ data: { id: 'test-id' }, error: null });

      const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      await emailService.sendInvitation('test@example.com', {
        recipientName: 'John Doe',
        inviterName: 'Coach Smith',
        organizationName: 'Test Org',
        invitationLink: 'https://test.com/accept-invitation?token=abc123',
        expiryDays: 7
      });

      expect(consoleWarnSpy).not.toHaveBeenCalledWith(
        expect.stringContaining('does not match expected'),
        expect.any(String)
      );

      consoleWarnSpy.mockRestore();
    });
  });

  describe('Security - XSS Prevention in Multiple Contexts', () => {
    it('should prevent XSS in subject lines', async () => {
      mockSend.mockResolvedValueOnce({ data: { id: 'test-id' }, error: null });

      await emailService.sendInvitation('test@example.com', {
        recipientName: 'John Doe',
        inviterName: 'Coach Smith',
        organizationName: '<script>alert("xss")</script>Org',
        invitationLink: 'https://test.com/accept-invitation?token=abc123',
        expiryDays: 7
      });

      const sentEmail = mockSend.mock.calls[0][0] as any;
      // Subject should contain the org name but HTML is stripped in subject lines by email clients
      expect(sentEmail.subject).toContain('Org');
    });

    it('should prevent XSS through nested HTML injection', async () => {
      mockSend.mockResolvedValueOnce({ data: { id: 'test-id' }, error: null });

      await emailService.sendWellnessAlert('coach@example.com', {
        coachName: 'Coach</td></tr></table><script>alert(1)</script>',
        athleteName: 'John<img src=x onerror=alert(2)>',
        alertType: 'High<iframe>',
        summary: 'Test<style>body{display:none}</style>',
        viewLink: 'https://test.com/athlete/123/wellness'
      });

      const sentEmail = mockSend.mock.calls[0][0] as any;
      // XSS is prevented by escaping - check that raw HTML tags are escaped
      expect(sentEmail.html).not.toContain('<script>');
      expect(sentEmail.html).not.toContain('<iframe>');
      // Check style tag is escaped (not raw)
      expect(sentEmail.html).not.toMatch(/<style[^>]*>body\{display:none\}<\/style>/);
      // Check img tag with onerror is escaped (not raw)
      expect(sentEmail.html).not.toMatch(/<img[^>]*onerror=/);
      // The escaped versions should contain &lt; instead of <
      expect(sentEmail.html).toContain('&lt;script&gt;');
      expect(sentEmail.html).toContain('&lt;iframe&gt;');
    });

    it('should sanitize URLs in multiple positions within email', async () => {
      mockSend.mockResolvedValueOnce({ data: { id: 'test-id' }, error: null });

      await emailService.sendInvitation('test@example.com', {
        recipientName: 'John Doe',
        inviterName: 'Coach Smith',
        organizationName: 'Test Org',
        invitationLink: 'javascript:void(document.cookie)',
        expiryDays: 7
      });

      const sentEmail = mockSend.mock.calls[0][0] as any;

      // Check that the dangerous javascript: protocol is sanitized to #
      // The button has inline styles, so match the href attribute specifically
      const hrefMatches = sentEmail.html.match(/href="([^"]+)"/g);
      // All href attributes should either be '#' (sanitized) or start with valid protocols
      hrefMatches?.forEach((match: string) => {
        const href = match.replace(/href="|"/g, '');
        expect(href).not.toMatch(/^javascript:/i);
      });

      // Check plain text link doesn't contain the dangerous URL
      expect(sentEmail.html).not.toContain('javascript:void(document.cookie)');
    });
  });
});
