import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('html2canvas-pro', () => ({
  default: vi.fn(async () => ({ toDataURL: () => 'data:image/png;base64,AAAA' })),
}));

import { captureTrendCharts } from '../chartExport';

describe('captureTrendCharts metric group', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('sends the group and label of the wrapper around a grouped chart', async () => {
    document.body.innerHTML =
      '<div data-metric-group="speed" data-metric-group-label="Speed" data-metric-section="trends"><div data-chart-metric="DASH_10YD"></div></div>';
    const [chart] = await captureTrendCharts();
    expect(chart).toMatchObject({ metricCode: 'DASH_10YD', group: 'speed', groupLabel: 'Speed', section: 'trends' });
  });

  it('omits the group on a section-level chart', async () => {
    document.body.innerHTML = '<div data-report-chart="radar"></div>';
    const [chart] = await captureTrendCharts();
    expect(chart.metricCode).toBe('radar');
    expect(chart.group).toBeUndefined();
    expect(chart.groupLabel).toBeUndefined();
    expect(chart.section).toBeUndefined();
  });

  it('waits for images inside a capture block to load before capturing it', async () => {
    const html2canvas = (await import('html2canvas-pro')).default as unknown as ReturnType<typeof vi.fn>;
    html2canvas.mockClear();
    document.body.innerHTML = '<div data-report-chart="runMedia:image:k"><img src="/api/x"></div>';
    const img = document.querySelector('img')!;
    Object.defineProperty(img, 'complete', { configurable: true, value: false });
    const done = captureTrendCharts();
    await new Promise((r) => setTimeout(r, 20));
    expect(html2canvas).not.toHaveBeenCalled();
    img.dispatchEvent(new Event('load'));
    await done;
    expect(html2canvas).toHaveBeenCalledTimes(1);
  });
});
