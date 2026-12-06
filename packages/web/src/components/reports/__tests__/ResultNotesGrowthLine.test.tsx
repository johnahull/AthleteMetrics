import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ResultNotesGrowthLine } from '../ResultNotesGrowthLine';
import { UNDER_16_LINE } from '@shared/result-note-copy';

const note = { band: 'near' as const, note: 'Jump height is about average for the age group.' };

describe('ResultNotesGrowthLine', () => {
  it('shows the fixed line once when the athlete is under 16 and a result carries a note', () => {
    render(<ResultNotesGrowthLine athlete={{ resultNotesGrowthLine: true, resultNotes: { VERTICAL_JUMP: note } }} />);
    expect(screen.getAllByText(UNDER_16_LINE)).toHaveLength(1);
  });

  it('shows nothing without a note, or when the athlete is not under 16', () => {
    const { container, rerender } = render(<ResultNotesGrowthLine athlete={{ resultNotesGrowthLine: true, resultNotes: { VERTICAL_JUMP: { band: 'near' as const, note: null } } }} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<ResultNotesGrowthLine athlete={{ resultNotesGrowthLine: false, resultNotes: { VERTICAL_JUMP: note } }} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<ResultNotesGrowthLine athlete={{}} />);
    expect(container).toBeEmptyDOMElement();
  });
});
