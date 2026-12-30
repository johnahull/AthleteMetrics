import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ReportService } from '../../services/report-service';

// No DB: every metric reads as higher is better
vi.mock('../../utils/metric-type', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/metric-type')>()),
  isLowerBetter: vi.fn(async () => false),
}));

import { generatePDF } from '../report-routes';

beforeEach(() => {
  vi.spyOn(ReportService.prototype, 'orderForResponse').mockImplementation(async (d: any) => d);
});

/** Text drawn, with its x position in PDF points, from the uncompressed content streams. */
async function drawn(data: any): Promise<Array<{ x: number; text: string }>> {
  const doc = await generatePDF({ name: 'R', organizationId: 'org-1' }, data);
  const out: Array<{ x: number; text: string }> = [];
  for (let p = 1; p <= doc.getNumberOfPages(); p++) {
    const ops = ((doc as any).internal.pages[p] as string[]).join('\n');
    for (const m of ops.matchAll(/([\d.]+) [\d.-]+ Td\s*\(((?:\\.|[^\\)])*)\) Tj/g)) {
      out.push({ x: Number(m[1]), text: m[2].replace(/\\(.)/g, '$1') });
    }
  }
  return out;
}

const names = Array.from({ length: 8 }, (_, i) => `Set ${i + 1}`);
const team = {
  reportType: 'team',
  generatedAt: '2026-11-01T02:30:00.000Z',
  athleteCount: 3,
  athleteRankings: [],
  metricLabels: { VERTICAL_JUMP: 'Vertical Jump', MILE: 'Mile' },
  metricFormats: { MILE: { displayFormat: 'duration', decimalPrecision: 0, unit: 's' } },
  teamStatistics: [
    {
      metric: 'VERTICAL_JUMP', average: 20, median: 20, min: 18, max: 22, units: 'in',
      benchmarks: names.map((name, i) => ({ name, value: 24 + i })),
    },
    {
      metric: 'MILE', average: 400, median: 400, min: 380, max: 420, units: 's',
      benchmarks: [{ name: 'Set 1', value: null, minValue: 300, maxValue: 330 }],
    },
  ],
};

describe('team PDF: Performance Snapshot prints the benchmark targets', () => {
  it('prints every target, formatted as on screen, within the page width', async () => {
    const items = await drawn(team);
    const joined = items.map((i) => i.text).join(' ');
    for (const name of names) expect(joined).toContain(name);
    for (let i = 0; i < 8; i++) expect(joined).toContain(`${24 + i}.00 in`);
    expect(joined).toContain('5:00');
    expect(joined).toContain('5:30');
    expect(Math.max(...items.map((i) => i.x))).toBeLessThan(595 - 36); // A4 width in points, less the margin
    if (process.env.SHOW_PDF_TEXT) console.log(items.map((i) => i.text).join(' | '));
  });

  it('prints no target table without benchmarks', async () => {
    const items = await drawn({ ...team, teamStatistics: team.teamStatistics.map(({ benchmarks: _b, ...s }) => s) });
    expect(items.map((i) => i.text)).not.toContain('Benchmark Targets');
  });
});
