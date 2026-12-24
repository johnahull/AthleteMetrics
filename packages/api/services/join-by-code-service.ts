/** Requests membership for a user who signed up (by email or Google) from a /join/CODE link. Never throws: the account must survive a bad code. */

import { storage } from '../storage';
import { coppaStatusAllowsJoining } from '@shared/coppa-utils';

export type JoinByCodeResult =
  | {
      status: 'approved' | 'pending';
      organizationName: string;
      /** The request is hidden from staff until a parent consents. Takes priority over awaitingEmailVerification. */
      awaitingParentalConsent?: true;
      /** An auto-approve organization adds the user once their email is verified. */
      awaitingEmailVerification?: true;
    }
  | { error: string };

/** What storage.createMembershipRequest throws for the user to read; any other text stays in the server log. */
const KNOWN_ERRORS = new Set([
  'Organization not found',
  'Organization does not accept membership requests',
  'You already have a pending membership request for this organization',
  'You are already a member of this organization',
]);

export async function requestMembershipByJoinCode(params: {
  userId: string;
  joinCode: string;
  ip?: string;
  userAgent?: string;
}): Promise<{ join: JoinByCodeResult; /** Set when a request was saved; not for the client */ request?: { id: string; organizationId: string } }> {
  const { userId, joinCode, ip, userAgent } = params;
  try {
    const org = await storage.getOrganizationByJoinCode(joinCode);
    if (!org) return { join: { error: 'Organization not found or join code is invalid' } };

    // Read before the request is saved: a failure after that must not report the join as failed
    const requester = await storage.getUser(userId);
    const discoveryMethod = 'direct_link';
    const request = await storage.createMembershipRequest({ userId, organizationId: org.id, discoveryMethod });

    const pending = request.status === 'pending';
    const awaitingParentalConsent = pending && !coppaStatusAllowsJoining(requester?.coppaStatus);
    const awaitingEmailVerification =
      pending && !awaitingParentalConsent && org.autoApproveRequests && requester?.isEmailVerified === false;

    try {
      await storage.createAuditLog({
        userId,
        action: 'membership_request_created',
        resourceType: 'membership_request',
        resourceId: request.id,
        details: JSON.stringify({
          organizationId: org.id,
          discoveryMethod,
          status: request.status,
          awaitingParentalConsent,
          awaitingEmailVerification,
        }),
        ipAddress: ip,
        userAgent,
      });
    } catch (auditError) {
      console.error('[Membership] Failed to audit join-code request:', auditError);
    }

    return {
      request: { id: request.id, organizationId: org.id },
      join: {
        status: request.status === 'approved' ? 'approved' : 'pending',
        organizationName: org.name,
        ...(awaitingParentalConsent && { awaitingParentalConsent: true as const }),
        ...(awaitingEmailVerification && { awaitingEmailVerification: true as const }),
      },
    };
  } catch (error) {
    if (error instanceof Error && KNOWN_ERRORS.has(error.message)) return { join: { error: error.message } };
    console.error('[Membership] Join by code failed:', error);
    return { join: { error: 'Could not join the organization' } };
  }
}
