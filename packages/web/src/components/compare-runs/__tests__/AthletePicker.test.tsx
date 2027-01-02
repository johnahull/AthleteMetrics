import React, { useState } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { AthletePicker, type Picked } from '../AthletePicker';

vi.mock('@tanstack/react-query', () => ({ useQuery: () => ({ data: [], isError: false, isLoading: false }) }));

function Host() {
  const [picked, setPicked] = useState<Picked[]>([{ id: 'a', name: 'Ann' }]);
  return <AthletePicker organizationId="o" picked={picked} onChange={setPicked} />;
}

describe('AthletePicker', () => {
  it('moves focus to Add athlete and says who was removed', () => {
    render(<Host />);
    fireEvent.click(screen.getByRole('button', { name: 'Remove Ann' }));
    expect(screen.getByRole('button', { name: 'Add athlete' })).toHaveFocus();
    expect(screen.getByRole('status')).toHaveTextContent('Ann removed');
  });
});
