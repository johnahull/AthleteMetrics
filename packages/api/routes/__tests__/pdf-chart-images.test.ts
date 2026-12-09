import { describe, it, expect, vi } from 'vitest';
import zlib from 'node:zlib';
import { jsPDF } from 'jspdf';
import { normalizeChartImages, addTrendChartsToPdf } from '../report-routes';

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf: Buffer) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type: string, data: Buffer) => {
  const body = Buffer.concat([Buffer.from(type), data]);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
};
function pngDataUrl(w: number, h: number): string {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // grayscale
  const raw = Buffer.alloc((w + 1) * h, 255);
  for (let y = 0; y < h; y++) raw[y * (w + 1)] = 0; // filter byte
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]);
  return `data:image/png;base64,${png.toString('base64')}`;
}

describe('normalizeChartImages group fields', () => {
  const png = 'data:image/png;base64,AAAA';
  const norm = (extra: Record<string, unknown>) => normalizeChartImages([{ metricCode: 'M', dataUrl: png, ...extra }])[0];

  it('keeps string group, groupLabel and section', () => {
    expect(norm({ group: 'speed', groupLabel: 'Speed', section: 'trends' })).toMatchObject({
      group: 'speed', groupLabel: 'Speed', section: 'trends',
    });
  });

  it('drops non-string and empty values', () => {
    const out = norm({ group: 5, groupLabel: { a: 1 }, section: '' });
    expect(out.group).toBeUndefined();
    expect(out.groupLabel).toBeUndefined();
    expect(out.section).toBeUndefined();
  });

  it('truncates over-length values to 60 characters', () => {
    const out = norm({ group: 'x'.repeat(500), groupLabel: 'y'.repeat(500), section: 'z'.repeat(500) });
    expect(out.group).toHaveLength(60);
    expect(out.groupLabel).toHaveLength(60);
    expect(out.section).toHaveLength(60);
  });
});

describe('addTrendChartsToPdf heading height', () => {
  // Page usable height is 263 and a block is 16 + image height. A 182x115 image makes two blocks
  // fit exactly (262); the 8-unit heading on the first chart must therefore push the second to a new page.
  const url = pngDataUrl(182, 115);
  const chart = (group?: string) => ({ metricCode: 'M', dataUrl: url, group, groupLabel: group });

  it('adds no page break when no chart has a group', () => {
    const doc = new jsPDF();
    addTrendChartsToPdf(doc, [chart(), chart()]);
    expect(doc.getNumberOfPages()).toBe(2); // cover page + one chart page
  });

  it('counts the heading in the page plan, and draws it with the same height', () => {
    const doc = new jsPDF();
    const imageY: number[] = [];
    vi.spyOn(doc, 'addImage').mockImplementation(((_d: any, _f: any, _x: number, y: number) => {
      imageY.push(y);
      return doc;
    }) as any);
    addTrendChartsToPdf(doc, [chart('speed'), chart('speed')]);
    expect(doc.getNumberOfPages()).toBe(3);
    // first chart: start 20 + heading 8 + title 6; second starts a fresh page at 20 + title 6 (no heading)
    expect(imageY).toEqual([34, 26]);
  });
});

describe('addTrendChartsToPdf repeated titles', () => {
  // A small image keeps several charts on one page
  const url = pngDataUrl(182, 20);
  const titlesDrawn = (charts: Array<Record<string, unknown>>) => {
    const doc = new jsPDF();
    const spy = vi.spyOn(doc, 'text');
    addTrendChartsToPdf(doc, charts as any);
    return spy.mock.calls.map((c) => c[0]);
  };

  it('prints a title once when consecutive charts share it on one page', () => {
    const run = { metricCode: 'SPRINT', dataUrl: url, title: 'Sprint runs — Yards' };
    expect(titlesDrawn([run, run]).filter((t) => t === 'Sprint runs — Yards')).toHaveLength(1);
  });

  it('still prints different consecutive titles', () => {
    expect(titlesDrawn([
      { metricCode: 'A', dataUrl: url, title: 'A chart' },
      { metricCode: 'B', dataUrl: url, title: 'B chart' },
    ])).toEqual(['A chart', 'B chart']);
  });

  it('repeats the title after a group heading', () => {
    const drawn = titlesDrawn([
      { metricCode: 'A', dataUrl: url, title: 'Same', group: 'g1', groupLabel: 'One' },
      { metricCode: 'A', dataUrl: url, title: 'Same', group: 'g2', groupLabel: 'Two' },
    ]);
    expect(drawn.filter((t) => t === 'Same')).toHaveLength(2);
  });

  it('repeats the title after a page break', () => {
    const tall = pngDataUrl(182, 115);
    const run = { metricCode: 'SPRINT', dataUrl: tall, title: 'Sprint runs — Yards' };
    // three tall blocks cannot share one page
    expect(titlesDrawn([run, run, run]).filter((t) => t === 'Sprint runs — Yards')).toHaveLength(2);
  });
});

describe('normalizeChartImages image cap', () => {
  const dataUrl = 'data:image/png;base64,AAAA';
  // What the report page really sends for the Flying runs section (FlyingRunsCard report mode)
  const flyTiles = { metricCode: 'flyRuns:YD:tiles', dataUrl, title: 'Flying runs \u2014 Yards' };
  const chart = (i: number) => ({ metricCode: `M${i}`, dataUrl, title: `Chart ${i}` });

  it('keeps the first 60 entries in page order, so the last sections (Flying runs) are cut first', () => {
    const images = [...Array.from({ length: 68 }, (_, i) => chart(i)), flyTiles, { ...flyTiles, metricCode: 'flyRuns:M:tiles' }];
    const out = normalizeChartImages(images);
    expect(out).toHaveLength(60);
    expect(out.map((o) => o.metricCode)).toEqual(images.slice(0, 60).map((o) => o.metricCode));
    expect(out.some((o) => o.metricCode.startsWith('flyRuns'))).toBe(false);
  });

  it('keeps a Flying runs image that is the 60th entry, and cuts it as the 61st', () => {
    const sixtieth = [...Array.from({ length: 59 }, (_, i) => chart(i)), flyTiles];
    expect(normalizeChartImages(sixtieth).map((o) => o.metricCode)).toContain('flyRuns:YD:tiles');
    const sixtyFirst = [...Array.from({ length: 60 }, (_, i) => chart(i)), flyTiles];
    expect(normalizeChartImages(sixtyFirst).map((o) => o.metricCode)).not.toContain('flyRuns:YD:tiles');
  });
});

describe('JPEG captures (AM-FEAT-035 kinograms)', () => {
  it('normalizeChartImages keeps a JPEG data URL and still drops other types', () => {
    const kept = normalizeChartImages([
      { metricCode: 'runMedia:image:r1', dataUrl: 'data:image/jpeg;base64,AAAA' },
      { metricCode: 'X', dataUrl: 'data:image/webp;base64,AAAA' },
    ]);
    expect(kept.map((k) => k.metricCode)).toEqual(['runMedia:image:r1']);
  });

  it('addTrendChartsToPdf draws a JPEG capture as JPEG', async () => {
    const sharp = (await import('sharp')).default;
    const jpeg = await sharp({ create: { width: 400, height: 100, channels: 3, background: '#888' } }).jpeg().toBuffer();
    const doc = new jsPDF();
    const spy = vi.spyOn(doc, 'addImage');
    addTrendChartsToPdf(doc, [
      { metricCode: 'runMedia:image:r1', dataUrl: `data:image/jpeg;base64,${jpeg.toString('base64')}` },
      { metricCode: 'M', dataUrl: pngDataUrl(182, 20) },
    ]);
    expect(spy.mock.calls.map((c) => c[1])).toEqual(['JPEG', 'PNG']);
  });
});
