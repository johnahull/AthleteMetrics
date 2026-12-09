import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MetricGroupGrid } from '../MetricGroupGrid';

const card = (code: string) => <div key={code} data-testid={`card-${code}`} />;
const cardsIn = (el: HTMLElement) => within(el).getAllByTestId(/^card-/).map((n) => n.dataset.testid);

describe('MetricGroupGrid', () => {
  it('groups cards in the fixed group order with a heading per group', () => {
    render(
      <MetricGroupGrid
        codes={['VERTICAL_JUMP', 'AGILITY_5105', 'DASH_40YD']}
        categories={{}}
        renderCard={card}
        headingLevel={2}
      />,
    );
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Speed', 'Agility', 'Power']);
    expect(cardsIn(screen.getByTestId('metric-group-speed'))).toEqual(['card-DASH_40YD']);
  });

  it('keeps the built-in test order inside a group by default', () => {
    render(<MetricGroupGrid codes={['TOP_SPEED', 'DASH_40YD', 'FLY10_TIME']} categories={{}} renderCard={card} headingLevel={2} />);
    expect(cardsIn(screen.getByTestId('metric-group-speed'))).toEqual(['card-DASH_40YD', 'card-FLY10_TIME', 'card-TOP_SPEED']);
  });

  it('keeps the caller order inside a group with sortWithinGroup="input"', () => {
    render(
      <MetricGroupGrid codes={['TOP_SPEED', 'DASH_40YD', 'FLY10_TIME']} categories={{}} renderCard={card} headingLevel={2} sortWithinGroup="input" />,
    );
    expect(cardsIn(screen.getByTestId('metric-group-speed'))).toEqual(['card-TOP_SPEED', 'card-DASH_40YD', 'card-FLY10_TIME']);
  });

  it('reads the category of a custom metric, case-insensitively, and sends unknown ones to Other', () => {
    render(
      <MetricGroupGrid
        codes={['CUSTOM_A', 'CUSTOM_B', 'CUSTOM_C']}
        categories={{ CUSTOM_A: 'Power', CUSTOM_B: 'Acceleration', CUSTOM_C: 'mystery' }}
        renderCard={card}
        headingLevel={2}
      />,
    );
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Speed', 'Power', 'Other']);
  });

  it('uses the heading level it is given', () => {
    render(<MetricGroupGrid codes={['DASH_40YD', 'VERTICAL_JUMP']} categories={{}} renderCard={card} headingLevel={3} />);
    expect(screen.getAllByRole('heading', { level: 3 })).toHaveLength(2);
    expect(screen.queryByRole('heading', { level: 2 })).not.toBeInTheDocument();
  });

  it('shows one flat grid with no heading when only one group is present', () => {
    render(<MetricGroupGrid codes={['DASH_40YD', 'TOP_SPEED']} categories={{}} renderCard={card} headingLevel={2} />);
    expect(screen.queryByRole('heading')).not.toBeInTheDocument();
    expect(screen.getAllByTestId(/^card-/)).toHaveLength(2);
  });

  it('shows one flat grid while categories are loading', () => {
    render(<MetricGroupGrid codes={['DASH_40YD', 'VERTICAL_JUMP']} categories={{}} loading renderCard={card} headingLevel={2} />);
    expect(screen.queryByRole('heading')).not.toBeInTheDocument();
    expect(screen.getAllByTestId(/^card-/)).toHaveLength(2);
  });

  it('renders nothing for no codes', () => {
    const { container } = render(<MetricGroupGrid codes={[]} categories={{}} renderCard={card} headingLevel={2} />);
    expect(container).toBeEmptyDOMElement();
  });
});
