import { apiClient } from '@/lib/api';

// Constants
const MANUAL_SHARE_INSTRUCTION = 'Use the copy link button to share manually.';

/**
 * Generates consistent invitation status messages for toasts
 * @param emailSent - Whether the email was successfully sent
 * @param email - The recipient's email address
 * @param action - Whether this is a new invitation ('created') or resending ('resent')
 * @returns Object with title and description for toast notification
 */
export function getInvitationStatusMessage(
  emailSent: boolean,
  email: string,
  action: 'created' | 'resent'
): { title: string; description: string } {
  if (emailSent) {
    const actionText = action === 'resent' ? 'resent to' : 'sent to';
    return {
      title: 'Success',
      description: `Invitation email ${actionText} ${email}`
    };
  } else {
    const failureAction = action === 'resent' ? 'extended' : 'created';
    return {
      title: action === 'created' ? 'Invitation Created' : 'Success',
      description: `Invitation ${failureAction} for ${email} - email delivery failed. ${MANUAL_SHARE_INSTRUCTION}`
    };
  }
}

/** Said before (button) and after (toast) a link is copied: each copy issues a new link. */
export const COPY_INVITATION_LINK_LABEL = 'Copy a new invitation link. Earlier links, also emailed ones, stop working.';

/**
 * Issues a new link for an open invitation and copies it. Existing links cannot be shown again.
 * Never throws: the returned toast says what happened.
 */
export async function copyNewInvitationLink(
  invitation: { id: string; email?: string | null },
): Promise<{ title: string; description: string; variant?: 'destructive'; duration?: number }> {
  let inviteLink: string;
  try {
    ({ inviteLink } = await apiClient.post<{ inviteLink: string }>(`/invitations/${invitation.id}/link`, {}));
  } catch (error) {
    return { title: 'Link not copied', description: error instanceof Error ? error.message : 'Please try again.', variant: 'destructive' };
  }
  try {
    await navigator.clipboard.writeText(inviteLink);
  } catch {
    // The earlier links have ended already, so show the new one until the user closes the message
    return {
      title: 'Copy this link yourself',
      description: `${inviteLink} (earlier links no longer work)`,
      variant: 'destructive',
      duration: Infinity,
    };
  }
  return {
    title: 'Copied to clipboard',
    description: `New invitation link for ${invitation.email || 'this user'}. Earlier links no longer work.`,
  };
}
