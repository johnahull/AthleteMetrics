import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { AthletesCardView } from '../athletes-card-view';

describe('AthletesCardView', () => {
  it('shows the team and claims nothing about measurements the list does not load', () => {
    render(
      <AthletesCardView
        athletes={[{
          id: 'a1', firstName: 'Bea', lastName: 'Lee', fullName: 'Bea Lee', birthYear: 2008, gender: 'F',
          graduationYear: 2026, teamName: 'Varsity, U19',
        }]}
      />
    );
    expect(screen.getByText('Varsity, U19')).toBeInTheDocument();
    expect(screen.queryByText(/last measured|total tests/i)).not.toBeInTheDocument();
  });
});
