import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { RunMediaReportCard } from '../RunMediaReportCard';
import type { ReportRunMedia } from '@shared/report-run-media-types';

const item = (id: string, over: Partial<ReportRunMedia> = {}): ReportRunMedia => ({
  id, sessionDate: '2026-10-25', runLinked: true, title: `Title ${id}`, cue: 'Tall hips', sprintPhase: 'acceleration',
  videoUrl: `https://www.youtube.com/watch?v=${id.padEnd(11, 'x')}`, hasImage: false, ...over,
});

describe('RunMediaReportCard', () => {
  it('lists each review: date, run or session, title, cue, phase and a link that also prints its address', () => {
    render(<RunMediaReportCard items={[item('a'), item('b', { runLinked: false, cue: null, sprintPhase: null, sessionDate: '2026-10-05' })]} />);
    expect(screen.getByRole('heading', { name: 'Form reviews' })).toBeInTheDocument();
    const rows = screen.getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByText('Oct 25, 2026')).toBeInTheDocument();
    expect(within(rows[0]).getByText('Run')).toBeInTheDocument();
    expect(within(rows[0]).getByText('Title a')).toBeInTheDocument();
    expect(within(rows[0]).getByText(/Focus: Tall hips/)).toBeInTheDocument();
    expect(within(rows[0]).getByText('Acceleration')).toBeInTheDocument();
    const link = within(rows[0]).getByRole('link', { name: /Title a/ });
    expect(link).toHaveAttribute('href', 'https://www.youtube.com/watch?v=axxxxxxxxxx');
    expect(link).toHaveAttribute('target', '_blank');
    expect(within(rows[0]).getByText('youtube.com/watch?v=axxxxxxxxxx')).toBeInTheDocument();
    expect(within(rows[1]).getByText('Session')).toBeInTheDocument();
    expect(within(rows[1]).queryByText(/Focus:/)).not.toBeInTheDocument();
  });

  it('is one capture block for the PDF', () => {
    const { container } = render(<RunMediaReportCard items={[item('a')]} />);
    const blocks = container.querySelectorAll('[data-report-chart]');
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toHaveAttribute('data-report-chart', 'runMedia:list:0');
    expect(blocks[0]).toHaveAttribute('data-report-chart-title', 'Form reviews');
  });

  it('splits a long list into several capture blocks so none is taller than a page', () => {
    const items = Array.from({ length: 13 }, (_, i) => item(`i${i}`));
    const { container } = render(<RunMediaReportCard items={items} />);
    const blocks = Array.from(container.querySelectorAll('[data-report-chart]'));
    expect(blocks.map(b => b.querySelectorAll('li').length)).toEqual([6, 6, 1]);
    expect(blocks.map(b => b.getAttribute('data-report-chart'))).toEqual(['runMedia:list:0', 'runMedia:list:1', 'runMedia:list:2']);
  });

  it('renders nothing for no items', () => {
    const { container } = render(<RunMediaReportCard items={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('an image-only item has its title and cue but no link, and says a kinogram is on file', () => {
    render(<RunMediaReportCard items={[item('k', { videoUrl: null, hasImage: true })]} />);
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText('Title k')).toBeInTheDocument();
    expect(screen.getByText('Kinogram on file')).toBeInTheDocument();
  });
});
