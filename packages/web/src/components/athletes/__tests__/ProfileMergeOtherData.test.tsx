import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ProfileMergeConfirm } from '../ProfileMergeConfirm';
import { ProfileMergePreview } from '../ProfileMergePreview';

const person = (id: string, fullName: string) => ({
  id, fullName, emails: [], measurementCount: 0, teamMembershipCount: 0, goalCount: 0, achievementCount: 0, wellnessResponseCount: 0,
  eventRegistrationCount: 0, hasGlobalAthleteLink: false, oauthProviders: [],
});
const props = {
  preview: {
    source: person('s', 'Sam Old'), target: person('t', 'Sam New'), conflicts: [], warnings: [], canMerge: true,
    otherData: [{ label: 'Parent links', source: 2, target: 1 }, { label: 'Coaching notes', source: 0, target: 4 }],
  },
  sourceAthlete: { id: 's', fullName: 'Sam Old' },
  targetAthlete: { id: 't', fullName: 'Sam New' },
};

describe('profile merge: other data that moves', () => {
  it('the preview shows both counts', () => {
    render(<ProfileMergePreview {...props} />);
    const row = screen.getByText('Parent links').closest('tr')!;
    expect(within(row).getAllByRole('cell').slice(0, 3).map((cell) => cell.textContent)).toEqual(['Parent links', '2', '1']);
  });

  it('the confirm step lists what the source brings, and does not call the profile empty', () => {
    render(<ProfileMergeConfirm {...props} onConfirm={vi.fn()} isLoading={false} />);
    expect(screen.getByText('Parent links').closest('li')).toHaveTextContent('2');
    expect(screen.queryByText('Coaching notes')).toBeNull();
    expect(screen.queryByText(/source profile is empty/)).toBeNull();
  });
});
