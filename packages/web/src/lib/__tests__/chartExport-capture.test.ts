import { describe, it, expect, vi, afterEach } from 'vitest';

const { toDataURL } = vi.hoisted(() => ({ toDataURL: vi.fn((type = 'image/png') => `data:${type};base64,AAAA`) }));
vi.mock('html2canvas-pro', () => ({
  default: vi.fn(async () => ({ toDataURL })),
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
    Object.defineProperty(img, 'naturalWidth', { configurable: true, value: 1600 });
    const done = captureTrendCharts();
    await new Promise((r) => setTimeout(r, 20));
    expect(html2canvas).not.toHaveBeenCalled();
    img.dispatchEvent(new Event('load'));
    await done;
    expect(html2canvas).toHaveBeenCalledTimes(1);
  });

  it('captures a kinogram block as JPEG (a photo as PNG would blow the PDF body limit) and other charts as PNG', async () => {
    toDataURL.mockClear();
    // One block per capture: concurrent captures in this file's mock setup reach the real html2canvas
    document.body.innerHTML = '<div data-report-chart="runMedia:image:k"><img src="/api/x"></div>';
    Object.defineProperty(document.querySelector('img')!, 'naturalWidth', { configurable: true, value: 1600 });
    expect((await captureTrendCharts())[0].dataUrl).toMatch(/^data:image\/jpeg;/);
    expect(toDataURL.mock.calls).toEqual([['image/jpeg', 0.85]]);
    toDataURL.mockClear();
    document.body.innerHTML = '<div data-report-chart="radar"></div>';
    expect((await captureTrendCharts())[0].dataUrl).toMatch(/^data:image\/png;/);
    expect(toDataURL.mock.calls).toEqual([['image/png']]);
  });

  it('skips (does not capture) a block whose image failed to load', async () => {
    const html2canvas = (await import('html2canvas-pro')).default as unknown as ReturnType<typeof vi.fn>;
    html2canvas.mockClear();
    document.body.innerHTML = '<div data-report-chart="runMedia:image:k"><img src="/api/x"></div>';
    const img = document.querySelector('img')!;
    Object.defineProperty(img, 'complete', { configurable: true, value: false });
    const done = captureTrendCharts();
    img.dispatchEvent(new Event('error')); // naturalWidth stays 0
    expect(await done).toEqual([]);
    expect(html2canvas).not.toHaveBeenCalled();
  });
});
