import { beforeEach, describe, expect, it, vi } from 'vitest';

const { post } = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock('@/lib/api', () => ({ apiClient: { post } }));

import { copyNewInvitationLink } from '../invitation-helpers';

const LINK = 'https://app.test/accept-invitation?token=new';
const writeText = vi.fn();

beforeEach(() => {
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  post.mockReset().mockResolvedValue({ inviteLink: LINK });
  writeText.mockReset().mockResolvedValue(undefined);
});

describe('copyNewInvitationLink', () => {
  it('copies the link the server issued and says the earlier ones ended', async () => {
    const toast = await copyNewInvitationLink({ id: 'inv-1', email: 'a@test.com' });
    expect(post).toHaveBeenCalledWith('/invitations/inv-1/link', {});
    expect(writeText).toHaveBeenCalledWith(LINK);
    expect(toast.description).toMatch(/a@test\.com.*Earlier links no longer work/);
    expect(toast.variant).toBeUndefined();
  });

  it('shows the new link when the browser refuses to copy, because the earlier ones ended', async () => {
    writeText.mockRejectedValue(new Error('denied'));
    const toast = await copyNewInvitationLink({ id: 'inv-1' });
    expect(toast.description).toContain(LINK);
    expect(toast.duration).toBe(Infinity); // the only place this link is shown
  });

  it('says why the server refused, and copies nothing', async () => {
    post.mockRejectedValue(new Error('sent by email only'));
    expect(await copyNewInvitationLink({ id: 'inv-1' })).toMatchObject({ description: 'sent by email only', variant: 'destructive' });
    expect(writeText).not.toHaveBeenCalled();
  });
});
