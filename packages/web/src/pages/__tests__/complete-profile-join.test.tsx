/**
 * /complete-profile with a stored join code (a first Google sign-in from a /join/CODE link).
 * Under 13: the organization is shown, can be removed, and is sent with the profile. 13+: goes on to /join/CODE.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import CompleteProfile from '../complete-profile';
import { apiClient } from '@/lib/api';
import { savePendingJoinCode, getPendingJoinCode } from '@/lib/pending-join-code';

vi.mock('wouter', () => ({ useLocation: () => ['/complete-profile', vi.fn()] }));
const user = { id: 'u1', missingProfileFields: ['birthDate'] };
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user, isLoading: false, logout: vi.fn() }) }));

const assign = vi.fn();
const post = vi.spyOn(apiClient, 'post');
const yearsAgo = (n: number) => `${new Date().getFullYear() - n}-01-01`;

function renderPage(birthDate: string, orgResponse: () => Promise<unknown>) {
  vi.stubGlobal('fetch', vi.fn(orgResponse));
  vi.stubGlobal('location', { origin: 'http://localhost', pathname: '/complete-profile', search: '', assign });
  render(<QueryClientProvider client={new QueryClient()}><CompleteProfile /></QueryClientProvider>);
  fireEvent.change(screen.getByLabelText('Date of Birth'), { target: { value: birthDate } });
  const parent = screen.queryByLabelText(/parent or guardian email/i);
  if (parent) fireEvent.change(parent, { target: { value: 'parent@example.com' } });
}
const orgFound = async () => ({ ok: true, json: async () => ({ organization: { name: 'Big Time Athletes' } }) });
const orgMissing = async () => ({ ok: false, json: async () => ({ message: 'Organization not found' }) });
const submit = () => fireEvent.click(screen.getByRole('button', { name: 'Continue' }));

describe('CompleteProfile with a join code', () => {
  beforeEach(() => {
    localStorage.clear();
    savePendingJoinCode('JOINBTA');
    post.mockReset();
    assign.mockReset();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('under 13: shows the organization, sends the code, clears it and reports the request', async () => {
    post.mockResolvedValue({
      requiresParentalConsent: true,
      join: { status: 'pending', organizationName: 'Big Time Athletes', awaitingParentalConsent: true },
    });
    renderPage(yearsAgo(10), orgFound);
    expect(await screen.findByText(/you are joining/i)).toHaveTextContent('Big Time Athletes');
    submit();
    expect(await screen.findByText(/request to join big time athletes is saved/i)).toBeInTheDocument();
    expect(post).toHaveBeenCalledWith('/profile/complete', expect.objectContaining({ joinCode: 'JOINBTA' }));
    expect(getPendingJoinCode()).toBeNull();
  });

  it('under 13: "Don\'t join" forgets the code and sends none', async () => {
    post.mockResolvedValue({ requiresParentalConsent: true });
    renderPage(yearsAgo(10), orgFound);
    fireEvent.click(await screen.findByRole('button', { name: /don't join/i }));
    expect(screen.queryByText(/you are joining/i)).not.toBeInTheDocument();
    expect(getPendingJoinCode()).toBeNull();
    submit();
    expect(await screen.findByText('Check with your parent')).toBeInTheDocument();
    expect(post.mock.calls[0][1]).not.toHaveProperty('joinCode');
  });

  it('under 13: cannot submit before the organization is shown', async () => {
    let answer!: (v: unknown) => void;
    renderPage(yearsAgo(10), () => new Promise((r) => { answer = r; }));
    await waitFor(() => expect(answer).toBeDefined());
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();
    answer(await orgFound());
    await screen.findByText(/you are joining/i);
    expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled();
  });

  it('under 13: an organization that cannot be shown is never sent', async () => {
    post.mockResolvedValue({ requiresParentalConsent: true });
    renderPage(yearsAgo(10), orgMissing);
    expect(await screen.findByText(/could not find the organization/i)).toBeInTheDocument();
    submit();
    expect(await screen.findByText('Check with your parent')).toBeInTheDocument();
    expect(post.mock.calls[0][1]).not.toHaveProperty('joinCode');
  });

  it('under 13: a failed join is shown on the consent screen', async () => {
    post.mockResolvedValue({ requiresParentalConsent: true, join: { error: 'Could not join the organization' } });
    renderPage(yearsAgo(10), orgFound);
    await screen.findByText(/you are joining/i);
    submit();
    expect(await screen.findByText(/could not join the organization.*once your account is approved/i)).toBeInTheDocument();
  });

  it('under 13: a failed submit keeps the code for the retry', async () => {
    post.mockRejectedValue(new Error('We could not start the parental consent request.'));
    renderPage(yearsAgo(10), orgFound);
    await screen.findByText(/you are joining/i);
    submit();
    expect(await screen.findByText(/could not start the parental consent/i)).toBeInTheDocument();
    expect(getPendingJoinCode()).toBe('JOINBTA');
  });

  it('13+: sends no code and goes on to the join page', async () => {
    post.mockResolvedValue({ success: true });
    renderPage(yearsAgo(16), orgFound);
    submit();
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/join/JOINBTA'));
    expect(post.mock.calls[0][1]).not.toHaveProperty('joinCode');
  });

  it('13+ without a code goes to the dashboard', async () => {
    localStorage.clear();
    post.mockResolvedValue({ success: true });
    renderPage(yearsAgo(30), orgFound);
    submit();
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/dashboard'));
  });
});
