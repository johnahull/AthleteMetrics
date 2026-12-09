import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import { AthleteRunCards } from '../AthleteRunCards';
import type { SprintRunMeasurement } from '@/utils/sprint-runs';
import type { FlyRunSourceRow } from '@/utils/fly-run-rows';

let reviewsData: any;
vi.mock('@/lib/athlete-form-reviews-api', () => ({ useFormReviews: () => ({ data: reviewsData }) }));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ organizationContext: 'org-1' }) }));
vi.mock('../AddFormReviewDialog', () => ({
  AddFormReviewDialog: ({ open, prefill }: any) => (open ? <div data-testid="dialog-stub">{`${prefill?.sessionDate}|${prefill?.runId}`}</div> : null),
}));

const row = (metric: string, value: number, split?: boolean) => ({
  importSource: 'device', metric, value: String(value), date: '2026-10-17', isVerified: true, organizationId: 'org-1', importBatchId: null, notes: null,
  calculationMetadata: { formula: split ? 'direct_import_split' : 'direct_import', runId: 'run-1', ...(split ? { parentMetric: 'DASH_40YD' } : {}) },
}) as unknown as SprintRunMeasurement & FlyRunSourceRow;
const measurements = [row('DASH_40YD', 5.5), row('DASH_10YD', 1.9, true)];
const review = { id: 'r1', title: 'Start drive', videoUrl: 'https://www.youtube.com/watch?v=abcdefghijk', sessionDate: '2026-10-17', runId: 'run-1', organizationId: 'org-1' };

describe('AthleteRunCards', () => {
  beforeEach(() => { reviewsData = { reviews: [review], writableOrganizations: [{ id: 'org-1', name: 'Org' }] }; });

  it('shows the review link on the run (athlete view, no add button)', () => {
    render(<AthleteRunCards athleteId="a1" athleteName="Sam" measurements={measurements} canAdd={false} />);
    expect(screen.getByRole('link', { name: /form review video: Start drive/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /add form review/i })).not.toBeInTheDocument();
  });

  it('an image-only review on the run has no video link (the image is shown by a later change)', () => {
    reviewsData = { reviews: [{ ...review, videoUrl: null }], writableOrganizations: [] };
    render(<AthleteRunCards athleteId="a1" athleteName="Sam" measurements={measurements} canAdd={false} />);
    expect(screen.queryByLabelText(/form review video/i)).not.toBeInTheDocument();
  });

  it('coach: the add button opens the dialog prefilled with the run', async () => {
    render(<AthleteRunCards athleteId="a1" athleteName="Sam" measurements={measurements} canAdd />);
    await userEvent.click(screen.getByRole('button', { name: /add form review for the run on/i }));
    expect(screen.getByTestId('dialog-stub')).toHaveTextContent('2026-10-17|run-1');
  });

  it('no add button when the viewer can write in none of the athlete organizations', () => {
    reviewsData = { reviews: [], writableOrganizations: [] };
    render(<AthleteRunCards athleteId="a1" athleteName="Sam" measurements={measurements} canAdd />);
    expect(screen.queryByRole('button', { name: /add form review/i })).not.toBeInTheDocument();
  });

  it('no data (the viewer may not see reviews): the cards still render, with no links', () => {
    reviewsData = undefined;
    render(<AthleteRunCards athleteId="a1" athleteName="Sam" measurements={measurements} canAdd />);
    expect(screen.getByRole('heading', { name: /sprint runs/i })).toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });
});
