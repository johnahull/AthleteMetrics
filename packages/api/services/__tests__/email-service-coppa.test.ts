/**
 * Unit tests — COPPA email templates in EmailService
 *
 * Covers the seven COPPA/minor-related template methods in email-service.ts:
 *  - sendParentalConsentRequest
 *  - sendConsentConfirmedNotification
 *  - sendExportReadyNotification
 *  - sendParentInvitation
 *  - sendDeletionRequestConfirmation
 *  - sendDeletionCompletedNotification
 *  - sendParentNotification (under-18 non-consent notification)
 *
 * Resend SDK is mocked — no real emails are sent.
 * No database connection is required.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { KEPT_AFTER_PRIVACY_DELETION } from '@shared/coppa-utils';
import { EmailService } from '../email-service';

// ---------------------------------------------------------------------------
// Mock Resend SDK
// ---------------------------------------------------------------------------

const mockSend = vi.fn();

vi.mock('resend', () => ({
  Resend: vi.fn().mockImplementation(function () { return {
    emails: {
      send: mockSend,
    },
  }; }),
}));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Returns the argument object passed to resend.emails.send on the nth call (0-indexed). */
function sentEmail(callIndex = 0): Record<string, any> {
  return mockSend.mock.calls[callIndex][0] as Record<string, any>;
}

// ---------------------------------------------------------------------------
// Suite
// ---------------------------------------------------------------------------

describe('EmailService — COPPA templates', () => {
  let emailService: EmailService;
  let originalEnv: NodeJS.ProcessEnv;

  beforeEach(() => {
    originalEnv = { ...process.env };

    process.env.RESEND_API_KEY = 'test-api-key-re_12345';
    process.env.EMAIL_FROM_ADDRESS = 'team@athletemetrics.io';
    process.env.EMAIL_FROM_NAME = 'AthleteMetrics Test';
    process.env.APP_URL = 'https://test.athletemetrics.com';

    vi.clearAllMocks();
    mockSend.mockResolvedValue({ data: { id: 'mock-email-id' }, error: null });

    emailService = new EmailService();
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  // -------------------------------------------------------------------------
  // sendParentalConsentRequest
  // -------------------------------------------------------------------------

  describe('sendParentalConsentRequest', () => {
    const validParams = {
      athleteName: 'Jane Doe',
      consentToken: 'abc123token',
      consentId: 'consent-uuid',
      expiresAt: new Date('2026-05-01T00:00:00Z'),
    };

    it('calls Resend with the correct recipient, subject, and html fields', async () => {
      const result = await emailService.sendParentalConsentRequest(
        'parent@example.com',
        validParams,
      );

      expect(result).toBe(true);
      expect(mockSend).toHaveBeenCalledTimes(1);

      const email = sentEmail();
      expect(email.to).toBe('parent@example.com');
      expect(email.subject).toContain("Jane Doe");
      expect(email.html).toBeDefined();
    });

    it('constructs the consent page URL from APP_URL and the token', async () => {
      await emailService.sendParentalConsentRequest('parent@example.com', validParams);

      const email = sentEmail();
      expect(email.html).toContain(
        'https://test.athletemetrics.com/consent/abc123token',
      );
    });

    it('XSS-escapes the athlete name in the HTML body', async () => {
      await emailService.sendParentalConsentRequest('parent@example.com', {
        ...validParams,
        athleteName: '<script>alert("xss")</script>',
      });

      const email = sentEmail();
      expect(email.html).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
      expect(email.html).not.toContain('<script>alert("xss")</script>');
    });

    it('says what approving does for each organization the child asked to join, in HTML and text', async () => {
      await emailService.sendParentalConsentRequest('parent@example.com', {
        ...validParams,
        joinRequests: [
          { organizationName: 'Big Time Athletes', autoApprove: true },
          { organizationName: 'City Club', autoApprove: false },
        ],
      });

      const email = sentEmail();
      for (const body of [email.html, email.text]) {
        expect(body).toContain('Granting permission adds your child to Big Time Athletes.');
        expect(body).toContain('Granting permission sends City Club a request for your child to join. The organization decides.');
      }
    });

    it('escapes the organization name in HTML and keeps it on one line in text', async () => {
      await emailService.sendParentalConsentRequest('parent@example.com', {
        ...validParams,
        joinRequests: [{ organizationName: '<img src=x onerror="a">\n\nReview here', autoApprove: true }],
      });

      const email = sentEmail();
      expect(email.html).not.toContain('<img src=x');
      expect(email.html).toContain('&lt;img src=x onerror=&quot;a&quot;&gt;');
      expect(email.text).toContain('onerror="a"> Review here.');
    });

    it('keeps the athlete name on one line in the text body', async () => {
      await emailService.sendParentalConsentRequest('parent@example.com', { ...validParams, athleteName: 'Jane\n\nReview here:  Doe' });
      expect(sentEmail().text).toContain('Jane Review here: Doe has registered');
      expect(sentEmail().text).not.toContain('Jane\n');
    });

    it('does not mention organizations when there is no join request', async () => {
      await emailService.sendParentalConsentRequest('parent@example.com', validParams);
      expect(sentEmail().html).not.toContain('Granting permission');
      expect(sentEmail().text).not.toContain('Granting permission');
    });

    it('returns false and does not send when parentEmail is invalid', async () => {
      const result = await emailService.sendParentalConsentRequest(
        'not-an-email',
        validParams,
      );

      expect(result).toBe(false);
      expect(mockSend).not.toHaveBeenCalled();
    });

    it('returns false and does not send when parentEmail is empty string', async () => {
      const result = await emailService.sendParentalConsentRequest('', validParams);

      expect(result).toBe(false);
      expect(mockSend).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // sendConsentConfirmedNotification
  // -------------------------------------------------------------------------

  describe('sendConsentConfirmedNotification', () => {
    it('calls Resend with correct recipient and includes athlete name in HTML', async () => {
      const result = await emailService.sendConsentConfirmedNotification(
        'athlete@example.com',
        { athleteName: 'Alex Smith' },
      );

      expect(result).toBe(true);
      expect(mockSend).toHaveBeenCalledTimes(1);

      const email = sentEmail();
      expect(email.to).toBe('athlete@example.com');
      expect(email.html).toContain('Alex Smith');
    });

    it('XSS-escapes the athlete name', async () => {
      await emailService.sendConsentConfirmedNotification('athlete@example.com', {
        athleteName: '<img src=x onerror=alert(1)>',
      });

      const email = sentEmail();
      expect(email.html).toContain('&lt;img src=x onerror=alert(1)&gt;');
      expect(email.html).not.toContain('<img src=x');
    });

    it('returns false and does not send when athleteEmail is invalid', async () => {
      const result = await emailService.sendConsentConfirmedNotification(
        'bad-email',
        { athleteName: 'Alex' },
      );

      expect(result).toBe(false);
      expect(mockSend).not.toHaveBeenCalled();
    });

    it('returns false when athleteEmail is empty string', async () => {
      const result = await emailService.sendConsentConfirmedNotification('', {
        athleteName: 'Alex',
      });

      expect(result).toBe(false);
      expect(mockSend).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // sendExportReadyNotification
  // -------------------------------------------------------------------------

  describe('sendExportReadyNotification', () => {
    const exportParams = {
      athleteName: 'Jordan Lee',
      downloadUrl: 'https://test.athletemetrics.com/exports/token-abc',
      expiresAt: new Date('2026-04-09T00:00:00Z'),
    };

    it('calls Resend with correct recipient and includes the download URL in HTML', async () => {
      const result = await emailService.sendExportReadyNotification(
        'parent@example.com',
        exportParams,
      );

      expect(result).toBe(true);
      expect(mockSend).toHaveBeenCalledTimes(1);

      const email = sentEmail();
      expect(email.to).toBe('parent@example.com');
      expect(email.html).toContain('https://test.athletemetrics.com/exports/token-abc');
    });

    it('includes the athlete name in HTML', async () => {
      await emailService.sendExportReadyNotification('parent@example.com', exportParams);

      expect(sentEmail().html).toContain('Jordan Lee');
    });

    it('XSS-escapes the athlete name in HTML', async () => {
      await emailService.sendExportReadyNotification('parent@example.com', {
        ...exportParams,
        athleteName: '<b>Injected</b>',
      });

      const email = sentEmail();
      expect(email.html).toContain('&lt;b&gt;Injected&lt;/b&gt;');
      expect(email.html).not.toContain('<b>Injected</b>');
    });

    it('returns false and does not send when parentEmail is invalid', async () => {
      const result = await emailService.sendExportReadyNotification(
        'not-valid',
        exportParams,
      );

      expect(result).toBe(false);
      expect(mockSend).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // sendParentInvitation
  // -------------------------------------------------------------------------

  describe('sendParentInvitation', () => {
    const inviteParams = {
      parentName: 'Bob Parent',
      athleteName: 'Sam Athlete',
      organizationName: 'Riverside High School',
      invitationLink: 'https://test.athletemetrics.com/accept-invitation?token=xyz',
      expiryDays: 7,
    };

    it('calls Resend with correct recipient and includes athlete name and org in HTML', async () => {
      const result = await emailService.sendParentInvitation(
        'parent@example.com',
        inviteParams,
      );

      expect(result).toBe(true);
      expect(mockSend).toHaveBeenCalledTimes(1);

      const email = sentEmail();
      expect(email.to).toBe('parent@example.com');
      expect(email.html).toContain('Sam Athlete');
      expect(email.html).toContain('Riverside High School');
    });

    it('clamps expiryDays to a minimum of 1', async () => {
      await emailService.sendParentInvitation('parent@example.com', {
        ...inviteParams,
        expiryDays: 0,
      });

      // expiryDays clamped to 1 — should show "1 day" in the HTML
      const email = sentEmail();
      expect(email.html).toContain('1 day');
    });

    it('clamps expiryDays to a maximum of 90', async () => {
      await emailService.sendParentInvitation('parent@example.com', {
        ...inviteParams,
        expiryDays: 999,
      });

      const email = sentEmail();
      expect(email.html).toContain('90 days');
    });

    it('uses "Parent/Guardian" as fallback when parentName is omitted', async () => {
      const { parentName: _omitted, ...paramsWithoutName } = inviteParams;
      await emailService.sendParentInvitation('parent@example.com', paramsWithoutName);

      expect(sentEmail().html).toContain('Parent/Guardian');
    });

    it('XSS-escapes athlete name and org name in HTML', async () => {
      await emailService.sendParentInvitation('parent@example.com', {
        ...inviteParams,
        athleteName: '<script>xss</script>',
        organizationName: 'Org & "Team"',
      });

      const email = sentEmail();
      expect(email.html).toContain('&lt;script&gt;xss&lt;/script&gt;');
      expect(email.html).toContain('Org &amp; &quot;Team&quot;');
    });

    it('returns false and does not send when parentEmail is invalid', async () => {
      const result = await emailService.sendParentInvitation('@@invalid', inviteParams);

      expect(result).toBe(false);
      expect(mockSend).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // sendDeletionRequestConfirmation
  // -------------------------------------------------------------------------

  describe('sendDeletionRequestConfirmation', () => {
    const deletionParams = {
      athleteName: 'Taylor Young',
      requestId: 'req-uuid-123',
    };

    it('calls Resend with correct recipient and includes athleteName and requestId in HTML', async () => {
      const result = await emailService.sendDeletionRequestConfirmation(
        'parent@example.com',
        deletionParams,
      );

      expect(result).toBe(true);
      expect(mockSend).toHaveBeenCalledTimes(1);

      const email = sentEmail();
      expect(email.to).toBe('parent@example.com');
      expect(email.html).toContain('Taylor Young');
      expect(email.html).toContain('req-uuid-123');
    });

    it('says which records are kept after a deletion', async () => {
      await emailService.sendDeletionRequestConfirmation('parent@example.com', deletionParams);

      const { html, text } = sentEmail();
      for (const body of [html, text]) expect(body).toContain(KEPT_AFTER_PRIVACY_DELETION);
      // Not a complete list, and it must not read as one
      expect(KEPT_AFTER_PRIVACY_DELETION).toMatch(/for example .*IP address.*browser.*invitations.*YouTube/);
    });

    it('XSS-escapes the athlete name', async () => {
      await emailService.sendDeletionRequestConfirmation('parent@example.com', {
        ...deletionParams,
        athleteName: '"><script>evil()</script>',
      });

      const email = sentEmail();
      expect(email.html).toContain('&gt;&lt;script&gt;evil()&lt;/script&gt;');
      expect(email.html).not.toContain('<script>evil()');
    });

    it('returns false and does not send when toEmail is invalid', async () => {
      const result = await emailService.sendDeletionRequestConfirmation(
        'bad',
        deletionParams,
      );

      expect(result).toBe(false);
      expect(mockSend).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // sendDeletionCompletedNotification
  // -------------------------------------------------------------------------

  describe('sendDeletionCompletedNotification', () => {
    const completedParams = {
      requestId: 'req-uuid-456',
      deletedCategories: ['measurements (12)', 'wellness_responses (3)', 'user_pii_cleared'],
      retained: ['Parental consent records (1)', 'Any signed <b>waivers</b>'],
    };

    it('calls Resend with correct recipient and includes requestId in HTML', async () => {
      const result = await emailService.sendDeletionCompletedNotification(
        'parent@example.com',
        completedParams,
      );

      expect(result).toBe(true);
      expect(mockSend).toHaveBeenCalledTimes(1);

      const email = sentEmail();
      expect(email.to).toBe('parent@example.com');
      expect(email.html).toContain('req-uuid-456');
    });

    it('renders each deleted category in the HTML', async () => {
      await emailService.sendDeletionCompletedNotification(
        'parent@example.com',
        completedParams,
      );

      const email = sentEmail();
      for (const category of completedParams.deletedCategories) {
        expect(email.html).toContain(category);
      }
    });

    it('names what was kept apart from what was deleted, in HTML and in text', async () => {
      await emailService.sendDeletionCompletedNotification('parent@example.com', completedParams);

      const { html, text } = sentEmail();
      for (const [body, waivers] of [[html, 'Any signed &lt;b&gt;waivers&lt;/b&gt;'], [text, 'Any signed <b>waivers</b>']]) {
        const [deleted, kept] = body.split('What was kept includes');
        expect(deleted).toContain('measurements (12)');
        expect(deleted).not.toMatch(/consent|waiver/i);
        expect(kept).toContain('Parental consent records (1)');
        expect(kept).toContain(waivers);
        expect(body).not.toContain('only the fact');
      }
    });

    it('XSS-escapes each deleted category string', async () => {
      await emailService.sendDeletionCompletedNotification('parent@example.com', {
        requestId: 'req-safe',
        deletedCategories: ['<script>pwned</script>'],
        retained: [],
      });

      const email = sentEmail();
      expect(email.html).toContain('&lt;script&gt;pwned&lt;/script&gt;');
      expect(email.html).not.toContain('<script>pwned</script>');
    });

    it('returns false and does not send when toEmail is invalid', async () => {
      const result = await emailService.sendDeletionCompletedNotification(
        'not-valid@@',
        completedParams,
      );

      expect(result).toBe(false);
      expect(mockSend).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // sendParentNotification (under-18 non-consent notification)
  // -------------------------------------------------------------------------

  describe('sendExportNoticeToOtherParent', () => {
    it('says that an export was requested, with no download link', async () => {
      expect(await emailService.sendExportNoticeToOtherParent('dad@example.com', { athleteName: '<b>Jordan</b> Lee' })).toBe(true);
      const email = sentEmail();
      expect(email.to).toBe('dad@example.com');
      expect(email.html).toContain('&lt;b&gt;Jordan&lt;/b&gt; Lee');
      for (const body of [email.html, email.text]) {
        expect(body).toMatch(/organization admin/);
        expect(body).not.toMatch(/https?:|download\//);
      }
    });

    it('returns false for an invalid address', async () => {
      expect(await emailService.sendExportNoticeToOtherParent('not-an-email', { athleteName: 'Jordan' })).toBe(false);
      expect(mockSend).not.toHaveBeenCalled();
    });
  });

  describe('sendParentNotification', () => {
    const validParams = {
      parentEmail: 'guardian@example.com',
      athleteFirstName: 'Jordan',
    };

    it('sends notification email with correct to and subject', async () => {
      const result = await emailService.sendParentNotification(validParams);

      expect(result).toBe(true);
      expect(mockSend).toHaveBeenCalledTimes(1);

      const email = sentEmail();
      expect(email.to).toBe('guardian@example.com');
      expect(email.subject).toContain('Jordan');
    });

    it('includes athlete name (XSS-escaped) in HTML body', async () => {
      const result = await emailService.sendParentNotification({
        parentEmail: 'guardian@example.com',
        athleteFirstName: '<script>alert("xss")</script>',
      });

      expect(result).toBe(true);
      const email = sentEmail();
      expect(email.html).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
      expect(email.html).not.toContain('<script>alert("xss")</script>');
    });

    it('includes parent registration link constructed from APP_URL', async () => {
      const result = await emailService.sendParentNotification(validParams);

      expect(result).toBe(true);
      const email = sentEmail();
      const encodedEmail = encodeURIComponent('guardian@example.com');
      expect(email.html).toContain(
        `https://test.athletemetrics.com/register?role=parent&email=${encodedEmail}`,
      );
    });

    it('returns false for invalid email', async () => {
      const result = await emailService.sendParentNotification({
        parentEmail: 'not-an-email',
        athleteFirstName: 'Jordan',
      });

      expect(result).toBe(false);
      expect(mockSend).not.toHaveBeenCalled();
    });

    it('returns false for empty email', async () => {
      const result = await emailService.sendParentNotification({
        parentEmail: '',
        athleteFirstName: 'Jordan',
      });

      expect(result).toBe(false);
      expect(mockSend).not.toHaveBeenCalled();
    });
  });
});
