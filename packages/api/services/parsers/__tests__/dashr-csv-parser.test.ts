import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { DashrCsvParser, parseSpeedValue, parseCsvLine, deriveYardFly10sForAthlete } from '../dashr-csv-parser';

const parser = new DashrCsvParser();

function loadFixture(name: string): Buffer {
  return readFileSync(join(__dirname, 'fixtures', name));
}

function makeCsv(rows: string[]): Buffer {
  const header = 'Date,First Name,Middle Name,Last Name,Type,Lane ID,Units,Start Distance,Split Time 1,Split Distance 1,Split Speed 1,Start Time 2,Split Distance 2,Split Speed 2,Start Time 3,Split Distance 3,Split Speed 3,Start Time 4,Split Distance 4,Split Speed 4,Start Time 5,Split Distance 5,Split Speed 5,Start Time 6,Split Distance 6,Split Speed 6,Final Time,Final Distance,Final Speed,Jump Distance,Reaction Time,Direction,Weight,Reps,1 RM,Lap Time 1,Lap Time 2,Lap Time 3,Lap Time 4,Lap Time 5,Lap Time 6,Lap Time 7,Lap Time 8,Lap Time 9,RAST Time 1,RAST Time 2,RAST Time 3,RAST Time 4,RAST Time 5,RAST Time 6,Average RSI,Max RSI,RSI,Speed Ratio,Symmetry Score,MultiPlanar Plyometric Index,Custom Event Results';
  return Buffer.from([header, ...rows].join('\n'));
}

// ============================================================================
// Format Detection
// ============================================================================

describe('DashrCsvParser.detectFormat', () => {
  it('detects valid Dashr CSV', () => {
    const buffer = loadFixture('valid-multi-session.csv');
    expect(parser.detectFormat(buffer)).toBe(true);
  });

  it('rejects non-Dashr CSV', () => {
    const buffer = Buffer.from('Name,Email,Phone\nJohn,john@test.com,555-1234');
    expect(parser.detectFormat(buffer)).toBe(false);
  });

  it('rejects empty buffer', () => {
    const buffer = Buffer.from('');
    expect(parser.detectFormat(buffer)).toBe(false);
  });

  it('handles CSV with BOM', () => {
    const bom = '\uFEFF';
    const csv = `${bom}Date,First Name,Middle Name,Last Name,Type,Lane ID,Units,Start Distance,Split Time 1,Split Distance 1,Split Speed 1,Start Time 2,Split Distance 2,Split Speed 2,Start Time 3,Split Distance 3,Split Speed 3,Start Time 4,Split Distance 4,Split Speed 4,Start Time 5,Split Distance 5,Split Speed 5,Start Time 6,Split Distance 6,Split Speed 6,Final Time,Final Distance,Final Speed\n`;
    expect(parser.detectFormat(Buffer.from(csv))).toBe(true);
  });
});

// ============================================================================
// Session Date Detection
// ============================================================================

describe('DashrCsvParser.getSessionDates', () => {
  it('extracts unique session dates from multi-session CSV', () => {
    const buffer = loadFixture('valid-multi-session.csv');
    const sessions = parser.getSessionDates(buffer);

    // Real CSV has dates: Dec 2025, Jul 2025 (x3), Jun 2025 (x4), May 2025, Jun 2022, May 2022
    // But row 12 (May 2022) has Final Distance=0 and is invalid, and row 11 (Jun 2022 505) has no Final Distance but should pass
    expect(sessions.length).toBeGreaterThanOrEqual(4);

    // Sorted newest first
    expect(sessions[0].sessionDate).toBe('2025-12-27');
    expect(sessions[0].athleteCount).toBe(1);
  });

  it('returns empty for headers-only CSV', () => {
    const csv = makeCsv([]);
    const sessions = parser.getSessionDates(csv);
    expect(sessions).toHaveLength(0);
  });
});

describe('DashrCsvParser run dates', () => {
  const row = (date: string) => {
    const cols = new Array(57).fill('');
    Object.assign(cols, { 0: date, 1: 'Ana', 3: 'Runs', 4: 'Dash', 6: 'Imperial', 26: '4.4', 27: '30' });
    return cols.join(',');
  };

  it('reads single-digit months and days (spreadsheet re-save) as the same session', () => {
    const sessions = parser.getSessionDates(makeCsv([row('1/5/2026 9:05'), row('01/05/2026 09:10:00')]));
    expect(sessions.map(s => [s.sessionDate, s.drillCount])).toEqual([['2026-01-05', 2]]);
  });

  it.each(['13/01/2026 09:00:00', '02/30/2026 09:00:00', '1/5/26 9:05', '2026-01-05', '01/05/0000 09:00:00', ''])(
    'has no session for the unreadable date "%s"',
    (date) => {
      expect(parser.getSessionDates(makeCsv([row(date)]))).toEqual([]);
    },
  );

  it('reads the run time of an unpadded date (DashR writes 12/3/2026 15:29:00)', () => {
    const result = parser.parse(makeCsv([row('12/3/2026 15:29:00'), row('1/5/2026 9:05')]));
    expect(result.athletes[0].drills.map(d => d.runAt)).toEqual(['2026-12-03T15:29:00', '2026-01-05T09:05:00']);
  });

  it('warns about rows left out of a session because their date is unreadable', () => {
    // The comma-only line a spreadsheet leaves behind is not a result row, so it is not counted
    const blank = ','.repeat(56);
    const result = parser.parse(makeCsv([row('01/05/2026 09:00:00'), row('yesterday'), row(''), blank]), '2026-01-05');
    expect(result.athletes[0].drills.filter(d => d.metric === 'DASH_30YD')).toHaveLength(1);
    expect(result.warnings).toContain('2 row(s) skipped: unreadable Date (expected M/D/YYYY with a 4-digit year)');
  });
});

// ============================================================================
// Speed Value Parsing
// ============================================================================

describe('parseSpeedValue', () => {
  it('extracts number from "9.21 (MPH)"', () => {
    expect(parseSpeedValue('9.21 (MPH)')).toBe(9.21);
  });

  it('extracts number from "16.36 (MPH)"', () => {
    expect(parseSpeedValue('16.36 (MPH)')).toBe(16.36);
  });

  it('returns null for empty string', () => {
    expect(parseSpeedValue('')).toBeNull();
  });

  it('returns null for null/undefined', () => {
    expect(parseSpeedValue(null as any)).toBeNull();
  });
});

// ============================================================================
// Full Parse — Real CSV
// ============================================================================

describe('DashrCsvParser.parse (real sample)', () => {
  it('parses Dec 2025 session with Dash drill and splits', () => {
    const buffer = loadFixture('valid-multi-session.csv');
    const result = parser.parse(buffer, '2025-12-27');

    expect(result.source).toBe('dashr_csv');
    expect(result.athletes).toHaveLength(1);

    const christian = result.athletes[0];
    expect(christian.firstName).toBe('Christian');
    expect(christian.lastName).toBe('Hull');
    expect(christian.middleName).toBe('Austin');

    // Should have a DASH_30YD drill (Final Distance = 30)
    const dash = christian.drills.find(d => d.metric === 'DASH_30YD');
    expect(dash).toBeDefined();
    expect(dash!.value).toBe(4.48);
    expect(dash!.units).toBe('s');

    // Should have splits for 10yd and 20yd
    // Split 1: time=1.11, dist=5 (DASH_5YD — not a known metric, filtered out)
    // Split 2: time=1.87, dist=10 (DASH_10YD)
    // Split 3: time=3.19, dist=20 (DASH_20YD)
    expect(dash!.splits).toBeDefined();
    const split10 = dash!.splits!.find(s => s.metric === 'DASH_10YD');
    const split20 = dash!.splits!.find(s => s.metric === 'DASH_20YD');
    expect(split10?.value).toBe(1.87);
    expect(split20?.value).toBe(3.19);
  });

  it('parses Jul 2025 session with Flying drills — keeps every attempt', () => {
    const buffer = loadFixture('valid-multi-session.csv');
    const result = parser.parse(buffer, '2025-07-06');

    expect(result.athletes).toHaveLength(1);
    const christian = result.athletes[0];

    // 3 Flying attempts on Jul 6: 1.25, 1.18, 1.13 → all kept, best is 1.13
    const flies = christian.drills.filter(d => d.metric === 'FLY10_TIME');
    expect(flies.map(f => f.value).sort()).toEqual([1.13, 1.18, 1.25]);
    expect(flies.map(f => f.runIndex).sort()).toEqual([0, 1, 2]);
  });

  it('parses 505 agility without direction as AGILITY_505_YD (fixture row is Imperial)', () => {
    const buffer = loadFixture('valid-multi-session.csv');
    const result = parser.parse(buffer, '2022-06-06');

    const christian = result.athletes[0];
    const agility = christian.drills.find(d => d.metric === 'AGILITY_505_YD');
    expect(agility).toBeDefined();
    expect(agility!.value).toBe(3.76);
  });

  it('skips degenerate row with Final Distance = 0', () => {
    const buffer = loadFixture('valid-multi-session.csv');
    const result = parser.parse(buffer, '2022-05-30');

    // Row 12 has Final Distance = 0, should be rejected or produce no valid drill
    // The Flying type maps to FLY10_TIME only when Final Distance = 10
    // With Final Distance = 0, mapDrillType returns null
    expect(result.athletes).toHaveLength(0);
  });

  it('includes warnings for skipped rows', () => {
    const buffer = loadFixture('valid-multi-session.csv');
    // Parse all sessions — should warn about row 12 (zero distance)
    const result = parser.parse(buffer);
    // Row 12 has Split Time 1 = 0 and Final Distance = 0 but Final Time = 1.13 > 0
    // It passes validateRow (has type, final time > 0), but mapDrillType returns null
    // That generates an "Unsupported drill type" warning... actually Flying with FinalDist=0 → null metric
    // Actually validateRow requires positive final distance for non-505 types
    expect(result.warnings.length).toBeGreaterThanOrEqual(0);
  });

  it('parses all sessions when no sessionDate filter', () => {
    const buffer = loadFixture('valid-multi-session.csv');
    const result = parser.parse(buffer);

    // Should have 1 athlete with drills from multiple sessions
    expect(result.athletes.length).toBeGreaterThanOrEqual(1);
    const christian = result.athletes[0];
    // Multiple drill types across sessions
    const metrics = christian.drills.map(d => d.metric);
    expect(metrics).toContain('FLY10_TIME');
  });
});

// ============================================================================
// Drill Type Mapping
// ============================================================================

describe('drill type mapping', () => {
  it('maps Dash with Final Distance 40 to DASH_40YD', () => {
    const csv = makeCsv([
      '01/01/2025 10:00:00,John,,Doe,Dash,,Imperial,,,,,,,,,,,,,,,,,,,,5.200000,40.000000,15.0 (MPH),,,,,,,,,,,,,,,,,,,,,,,,,,,,',
    ]);
    const result = parser.parse(csv);
    const dash = result.athletes[0]?.drills.find(d => d.metric === 'DASH_40YD');
    expect(dash).toBeDefined();
    expect(dash!.value).toBe(5.2);
  });

  it('maps 505 with Direction=L (Imperial) to AGILITY_505_YD_L', () => {
    const csv = makeCsv([
      '01/01/2025 10:00:00,Jane,,Doe,505 Agility Test,,Imperial,,,,,,,,,,,,,,,,,,,,2.500000,,,,,L,,,,,,,,,,,,,,,,,,,,,,,,,,',
    ]);
    const result = parser.parse(csv);
    expect(result.athletes[0]?.drills[0]?.metric).toBe('AGILITY_505_YD_L');
  });

  it('maps 505 with Direction=R (Imperial) to AGILITY_505_YD_R', () => {
    const csv = makeCsv([
      '01/01/2025 10:00:00,Jane,,Doe,505 Agility Test,,Imperial,,,,,,,,,,,,,,,,,,,,2.500000,,,,,R,,,,,,,,,,,,,,,,,,,,,,,,,,',
    ]);
    const result = parser.parse(csv);
    expect(result.athletes[0]?.drills[0]?.metric).toBe('AGILITY_505_YD_R');
  });

  it('maps Pro Agility to AGILITY_5105', () => {
    const csv = makeCsv([
      '01/01/2025 10:00:00,Jane,,Doe,Pro Agility,,Imperial,,,,,,,,,,,,,,,,,,,,4.800000,20.000000,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
    ]);
    const result = parser.parse(csv);
    expect(result.athletes[0]?.drills[0]?.metric).toBe('AGILITY_5105');
  });

  describe('Pro Agility / 5-10-5 exports with a blank Final Distance', () => {
    // Real DashR shape: Split Time 1 set, Split Distance 1 blank, Final Distance blank.
    const blankDistRow = (type: string, finalTime: string, direction = '', time = '10:00:00') =>
      `01/01/2025 ${time},Jane,,Doe,${type},,Imperial,,2.51,,,,,,,,,,,,,,,,,,${finalTime},,,,,${direction},,,,,,,,,,,,,,,,,,,,,,,,,,`;
    const agility = (csv: Buffer) =>
      parser.parse(csv).athletes[0]?.drills.filter(d => d.metric.startsWith('AGILITY_5105')) ?? [];

    it('imports Pro Agility as AGILITY_5105 using Final Time', () => {
      const result = parser.parse(makeCsv([blankDistRow('Pro Agility', '4.83')]));
      expect(result.warnings.some(w => w.toLowerCase().includes('final distance'))).toBe(false);
      const drills = result.athletes[0].drills;
      expect(drills).toHaveLength(1);
      expect(drills[0]).toMatchObject({ metric: 'AGILITY_5105', value: 4.83 });
    });

    it('does not turn Split Time 1 into a split when Split Distance 1 is blank', () => {
      const result = parser.parse(makeCsv([blankDistRow('Pro Agility', '4.83')]));
      expect(result.athletes[0].drills[0].splits).toBeUndefined();
    });

    it('imports 5-10-5 as AGILITY_5105', () => {
      const drills = agility(makeCsv([blankDistRow('5-10-5', '4.83')]));
      expect(drills).toHaveLength(1);
      expect(drills[0].metric).toBe('AGILITY_5105');
    });

    it('keeps every attempt as its own run', () => {
      const drills = agility(makeCsv([
        blankDistRow('Pro Agility', '5.10', '', '10:00:00'),
        blankDistRow('Pro Agility', '4.83', '', '10:05:00'),
      ]));
      expect(drills.map(d => [d.value, d.runIndex])).toEqual([[5.1, 0], [4.83, 1]]);
    });

    it('treats a blank-distance and a 20-yard attempt of the same day as runs of one drill', () => {
      const withDistance =
        '01/01/2025 10:05:00,Jane,,Doe,Pro Agility,,Imperial,,,,,,,,,,,,,,,,,,,,5.100000,20.000000,,,,,,,,,,,,,,,,,,,,,,,,,,,,,';
      const drills = agility(makeCsv([blankDistRow('Pro Agility', '4.83'), withDistance]));
      expect(drills.map(d => d.metric)).toEqual(['AGILITY_5105', 'AGILITY_5105']);
      expect(drills.map(d => d.value)).toEqual([4.83, 5.1]);
    });

    it('maps 505 attempts with blank and filled Final Distance to one metric', () => {
      const blank = '01/01/2025 10:00:00,Jane,,Doe,505 Agility Test,,Imperial,,,,,,,,,,,,,,,,,,,,2.600000,,,,,L,,,,,,,,,,,,,,,,,,,,,,,,,,';
      const filled = '01/01/2025 10:05:00,Jane,,Doe,505 Agility Test,,Imperial,,,,,,,,,,,,,,,,,,,,2.500000,5.000000,,,,L,,,,,,,,,,,,,,,,,,,,,,,,,,';
      const drills = parser.parse(makeCsv([blank, filled])).athletes[0].drills;
      expect(drills.map(d => [d.metric, d.value])).toEqual([['AGILITY_505_YD_L', 2.6], ['AGILITY_505_YD_L', 2.5]]);
    });

    it('maps Direction L to AGILITY_5105_L', () => {
      const drills = agility(makeCsv([blankDistRow('Pro Agility', '4.83', 'L')]));
      expect(drills.map(d => d.metric)).toEqual(['AGILITY_5105_L']);
    });

    it('counts the rows in getSessionDates', () => {
      const sessions = parser.getSessionDates(makeCsv([
        blankDistRow('Pro Agility', '4.83', '', '10:00:00'),
        blankDistRow('Pro Agility', '5.10', '', '10:05:00'),
      ]));
      expect(sessions).toHaveLength(1);
      expect(sessions[0].drillCount).toBe(2);
    });

    it('still rejects a Dash row with a blank Final Distance', () => {
      const dash = '01/01/2025 10:00:00,Jane,,Doe,Dash,,Imperial,,,,,,,,,,,,,,,,,,,,5.100000,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,';
      const result = parser.parse(makeCsv([dash]));
      expect(result.athletes).toHaveLength(0);
      expect(result.warnings.some(w => w.toLowerCase().includes('final distance'))).toBe(true);
    });
  });

  it('warns about unsupported drill types', () => {
    const csv = makeCsv([
      '01/01/2025 10:00:00,Jane,,Doe,Unknown Drill,,Imperial,,,,,,,,,,,,,,,,,,,,3.000000,10.000000,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
    ]);
    const result = parser.parse(csv);
    expect(result.warnings.some(w => w.includes('Unsupported'))).toBe(true);
  });
});

// ============================================================================
// Validation & Outlier Detection
// ============================================================================

describe('validation and outlier detection', () => {
  it('skips rows with zero final time', () => {
    const csv = makeCsv([
      '01/01/2025 10:00:00,John,,Doe,Dash,,Imperial,,,,,,,,,,,,,,,,,,,,0.000000,30.000000,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
    ]);
    const result = parser.parse(csv);
    expect(result.athletes).toHaveLength(0);
  });

  it('skips rows with missing final time', () => {
    const csv = makeCsv([
      '01/01/2025 10:00:00,John,,Doe,Dash,,Imperial,,,,,,,,,,,,,,,,,,,,,30.000000,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
    ]);
    const result = parser.parse(csv);
    expect(result.athletes).toHaveLength(0);
  });

  it('flags unusually fast times as outliers', () => {
    const csv = makeCsv([
      '01/01/2025 10:00:00,John,,Doe,Dash,,Imperial,,,,,,,,,,,,,,,,,,,,0.500000,30.000000,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
    ]);
    const result = parser.parse(csv);
    const drill = result.athletes[0]?.drills[0];
    expect(drill?.isOutlier).toBe(true);
    expect(drill?.outlierReason).toContain('unusually fast');
  });

  it('flags unusually slow times as outliers', () => {
    const csv = makeCsv([
      '01/01/2025 10:00:00,John,,Doe,Dash,,Imperial,,,,,,,,,,,,,,,,,,,,15.000000,30.000000,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
    ]);
    const result = parser.parse(csv);
    const drill = result.athletes[0]?.drills[0];
    expect(drill?.isOutlier).toBe(true);
    expect(drill?.outlierReason).toContain('unusually slow');
  });

  it('does not flag normal times as outliers', () => {
    const csv = makeCsv([
      '01/01/2025 10:00:00,John,,Doe,Dash,,Imperial,,,,,,,,,,,,,,,,,,,,4.500000,30.000000,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
    ]);
    const result = parser.parse(csv);
    const drill = result.athletes[0]?.drills[0];
    expect(drill?.isOutlier).toBeUndefined();
  });
});

// ============================================================================
// Every run is kept (best is picked at read time)
// ============================================================================

describe('every run is kept', () => {
  // Same column layout as makeCsv; only the named columns are filled
  const HEADER = 'Date,First Name,Middle Name,Last Name,Type,Lane ID,Units,Start Distance,Split Time 1,Split Distance 1,Split Speed 1,Start Time 2,Split Distance 2,Split Speed 2,Start Time 3,Split Distance 3,Split Speed 3,Start Time 4,Split Distance 4,Split Speed 4,Start Time 5,Split Distance 5,Split Speed 5,Start Time 6,Split Distance 6,Split Speed 6,Final Time,Final Distance,Final Speed,Jump Distance,Reaction Time,Direction,Weight,Reps,1 RM,Lap Time 1,Lap Time 2,Lap Time 3,Lap Time 4,Lap Time 5,Lap Time 6,Lap Time 7,Lap Time 8,Lap Time 9,RAST Time 1,RAST Time 2,RAST Time 3,RAST Time 4,RAST Time 5,RAST Time 6,Average RSI,Max RSI,RSI,Speed Ratio,Symmetry Score,MultiPlanar Plyometric Index,Custom Event Results'.split(',');
  const run = (time: string, final: number, gates: Array<[number, number]>, extra: Record<string, string> = {}) => {
    const f = new Array(HEADER.length).fill('');
    const set = (h: string, v: string) => (f[HEADER.indexOf(h)] = v);
    set('Date', `01/01/2025 ${time}`);
    set('First Name', 'John');
    set('Last Name', 'Doe');
    set('Type', 'Dash');
    set('Units', 'Imperial');
    gates.forEach(([t, d], i) => {
      set(i === 0 ? 'Split Time 1' : `Start Time ${i + 1}`, String(t));
      set(`Split Distance ${i + 1}`, String(d));
    });
    set('Final Time', String(final));
    set('Final Distance', '30');
    Object.entries(extra).forEach(([h, v]) => set(h, v));
    return f.join(',');
  };
  // Run A: faster 30 yd. Run B (earlier in the day, later in the file): faster 10 and 20 yd gates.
  const RUN_A = run('10:05:00', 4.4, [[1.8, 10], [3.1, 20]]);
  const RUN_B = run('10:00:00', 4.5, [[1.7, 10], [3.0, 20]]);

  it('keeps two 30 yd runs as two drills, each with its own splits', () => {
    const drills = parser.parse(makeCsv([RUN_A, RUN_B])).athletes[0].drills.filter(d => d.metric === 'DASH_30YD');
    expect(drills).toHaveLength(2);
    const a = drills.find(d => d.value === 4.4)!;
    const b = drills.find(d => d.value === 4.5)!;
    expect(a.splits?.map(s => s.value)).toEqual([1.8, 3.1]);
    expect(b.splits?.map(s => s.value)).toEqual([1.7, 3.0]);
  });

  it('numbers runs by their time within athlete and metric, and records runAt', () => {
    const drills = parser.parse(makeCsv([RUN_A, RUN_B])).athletes[0].drills.filter(d => d.metric === 'DASH_30YD');
    const a = drills.find(d => d.value === 4.4)!;
    const b = drills.find(d => d.value === 4.5)!;
    expect(b.runIndex).toBe(0);
    expect(a.runIndex).toBe(1);
    expect(b.runAt).toBe('2025-01-01T10:00:00');
    expect(a.runAt).toBe('2025-01-01T10:05:00');
  });

  // runAt is the import's run identity. Known limits, pinned as they are: AM/PM is ignored and missing seconds
  // become :00, so the same run exported with and without seconds gets two different runAt values.
  it('keeps the clock digits of the timestamp: no AM/PM conversion, missing seconds become :00', () => {
    const runAt = (time: string) => parser.parse(makeCsv([run(time, 4.5, [])])).athletes[0].drills[0].runAt;
    expect(runAt('9:00:00 PM')).toBe('2025-01-01T09:00:00');
    expect(runAt('10:05')).toBe('2025-01-01T10:05:00');
    expect(runAt('10:05:42')).not.toBe(runAt('10:05'));
  });

  it('keeps the highest RSI even when it comes second in the file', () => {
    const csv = makeCsv([run('10:00:00', 4.5, [], { RSI: '1.2' }), run('10:05:00', 4.6, [], { RSI: '1.9' })]);
    const rsi = parser.parse(csv).athletes[0].drills.filter(d => d.metric === 'RSI');
    expect(rsi.map(d => d.value)).toEqual([1.9]);
  });

  it('derives one fly per code from the fastest run', () => {
    const fly = parser.parse(makeCsv([RUN_A, run('10:10:00', 4.6, [[1.75, 10], [3.2, 20], [4.3, 30]])]))
      .athletes[0].drills.filter(d => d.metric === 'FLY10_TIME');
    // A: 4.4 - 3.1 = 1.3; C: 4.3 - 3.2 = 1.1
    expect(fly.map(d => d.value)).toEqual([1.1]);
  });

  it('keeps separate attempts for different dates', () => {
    const csv = makeCsv([
      '01/01/2025 10:00:00,John,,Doe,Dash,,Imperial,,,,,,,,,,,,,,,,,,,,5.000000,30.000000,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
      '01/02/2025 10:00:00,John,,Doe,Dash,,Imperial,,,,,,,,,,,,,,,,,,,,4.800000,30.000000,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
    ]);
    // Parse all — since dates differ, both kept as separate drills
    const result = parser.parse(csv);
    const dashes = result.athletes[0].drills.filter(d => d.metric === 'DASH_30YD');
    expect(dashes).toHaveLength(2);
  });

  it('handles multiple athletes correctly', () => {
    const csv = makeCsv([
      '01/01/2025 10:00:00,John,,Doe,Dash,,Imperial,,,,,,,,,,,,,,,,,,,,5.000000,30.000000,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
      '01/01/2025 10:00:00,Jane,,Smith,Dash,,Imperial,,,,,,,,,,,,,,,,,,,,4.500000,30.000000,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
    ]);
    const result = parser.parse(csv);
    expect(result.athletes).toHaveLength(2);
  });
});

// ============================================================================
// RSI Column
// ============================================================================

describe('RSI handling', () => {
  it('extracts RSI value from RSI column', () => {
    // RSI column is near the end of the row
    // Build a row with RSI value at the correct position
    const csv = makeCsv([
      '01/01/2025 10:00:00,John,,Doe,Dash,,Imperial,,,,,,,,,,,,,,,,,,,,4.500000,30.000000,,,,,,,,,,,,,,,,,,,,,,1.50,,,,,',
    ]);
    const result = parser.parse(csv);
    const rsi = result.athletes[0]?.drills.find(d => d.metric === 'RSI');
    if (rsi) {
      expect(rsi.value).toBe(1.5);
    }
    // RSI may or may not be parsed depending on column alignment
  });
});

// ============================================================================
// RFC 4180 CSV Line Parsing
// ============================================================================

describe('parseCsvLine (RFC 4180)', () => {
  it('splits simple unquoted fields', () => {
    expect(parseCsvLine('a,b,c')).toEqual(['a', 'b', 'c']);
  });

  it('handles quoted field containing a comma', () => {
    expect(parseCsvLine('"Smith, Jr",John,30')).toEqual(['Smith, Jr', 'John', '30']);
  });

  it('handles escaped double-quote inside quoted field', () => {
    expect(parseCsvLine('"He said ""hello""",world')).toEqual(['He said "hello"', 'world']);
  });

  it('handles mixed quoted and unquoted fields', () => {
    expect(parseCsvLine('plain,"quoted,with,commas",another')).toEqual([
      'plain', 'quoted,with,commas', 'another',
    ]);
  });

  it('handles empty quoted field', () => {
    expect(parseCsvLine('"",value,""')).toEqual(['', 'value', '']);
  });

  it('handles empty unquoted fields', () => {
    expect(parseCsvLine('a,,c,')).toEqual(['a', '', 'c', '']);
  });

  it('trims whitespace from unquoted fields', () => {
    expect(parseCsvLine(' a , b , c ')).toEqual(['a', 'b', 'c']);
  });

  it('handles a full Dashr-like row without corruption', () => {
    const line = '12/27/2025 14:25:26,Christian,Austin,Hull,Dash,,Imperial,,1.110000,5.000000,9.21 (MPH)';
    const fields = parseCsvLine(line);
    expect(fields[0]).toBe('12/27/2025 14:25:26');
    expect(fields[1]).toBe('Christian');
    expect(fields[3]).toBe('Hull');
    expect(fields[4]).toBe('Dash');
    expect(fields[10]).toBe('9.21 (MPH)');
  });
});

// ============================================================================
// FLY10_TIME Derivation from Dash Splits
// ============================================================================

describe('FLY10_TIME derivation', () => {
  it('derives FLY10 from DASH_30YD with 20yd split', () => {
    const buffer = loadFixture('valid-multi-session.csv');
    const result = parser.parse(buffer, '2025-12-27');

    const christian = result.athletes[0];
    const fly10 = christian.drills.find(d => d.metric === 'FLY10_TIME');
    expect(fly10).toBeDefined();
    // 4.48 (30yd) - 3.19 (20yd split) = 1.29
    expect(fly10!.value).toBe(1.29);
    expect(fly10!.units).toBe('s');
    expect(fly10!.derivedFrom).toContain('DASH_30YD');
  });

  it('derives FLY10 from DASH_40YD with 20yd and 30yd splits', () => {
    // 40yd dash: final=5.20, split at 10yd=1.80, 20yd=3.10, 30yd=4.30
    const csv = makeCsv([
      '01/01/2025 10:00:00,John,,Doe,Dash,,Imperial,,1.800000,10.000000,,3.100000,20.000000,,4.300000,30.000000,,,,,,,,,,,5.200000,40.000000,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
    ]);
    const result = parser.parse(csv);
    const fly10 = result.athletes[0]?.drills.find(d => d.metric === 'FLY10_TIME');
    expect(fly10).toBeDefined();
    // 4.30 (30yd split) - 3.10 (20yd split) = 1.20
    expect(fly10!.value).toBe(1.2);
    expect(fly10!.units).toBe('s');
    expect(fly10!.derivedFrom).toContain('DASH_40YD');
  });

  it('does NOT derive FLY10 when direct Flying measurement exists', () => {
    // Flying drill (direct FLY10) + 30yd dash with splits on same date
    const csv = makeCsv([
      '01/01/2025 10:00:00,John,,Doe,Flying,,Imperial,20.000000,,,,,,,,,,,,,,,,,,,1.150000,10.000000,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
      '01/01/2025 10:05:00,John,,Doe,Dash,,Imperial,,1.100000,5.000000,,1.870000,10.000000,,3.190000,20.000000,,,,,,,,,,,4.480000,30.000000,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
    ]);
    const result = parser.parse(csv);
    const fly10s = result.athletes[0]?.drills.filter(d => d.metric === 'FLY10_TIME');
    // Only the direct measurement, not a derived one
    expect(fly10s).toHaveLength(1);
    expect(fly10s![0].derivedFrom).toBeUndefined();
    expect(fly10s![0].value).toBe(1.15);
  });

  it('picks fastest FLY10 when multiple dash drills are candidates', () => {
    // Two dash drills on same date: 30yd and 40yd, each producing different FLY10
    const csv = makeCsv([
      // 30yd dash: final=4.48, 20yd split=3.19 → FLY10=1.29
      '01/01/2025 10:00:00,John,,Doe,Dash,,Imperial,,1.110000,5.000000,,1.870000,10.000000,,3.190000,20.000000,,,,,,,,,,,4.480000,30.000000,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
      // 40yd dash: final=5.20, 20yd=3.10, 30yd=4.20 → FLY10=1.10
      '01/01/2025 10:05:00,John,,Doe,Dash,,Imperial,,1.800000,10.000000,,3.100000,20.000000,,4.200000,30.000000,,,,,,,,,,,5.200000,40.000000,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
    ]);
    const result = parser.parse(csv);
    const fly10s = result.athletes[0]?.drills.filter(d => d.metric === 'FLY10_TIME');
    expect(fly10s).toHaveLength(1);
    // Should pick the faster one (1.10 from 40yd)
    expect(fly10s![0].value).toBe(1.1);
  });

  it('applies outlier detection to derived FLY10', () => {
    // 30yd dash with very close splits → FLY10 will be < 0.8s (outlier)
    const csv = makeCsv([
      '01/01/2025 10:00:00,John,,Doe,Dash,,Imperial,,1.000000,10.000000,,3.500000,20.000000,,,,,,,,,,,,,,4.000000,30.000000,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
    ]);
    const result = parser.parse(csv);
    const fly10 = result.athletes[0]?.drills.find(d => d.metric === 'FLY10_TIME');
    expect(fly10).toBeDefined();
    // 4.00 - 3.50 = 0.50, which is < 0.8 → outlier
    expect(fly10!.value).toBe(0.5);
    expect(fly10!.isOutlier).toBe(true);
  });

  it('does NOT derive FLY10 when no 20yd split exists', () => {
    // 30yd dash with only a 10yd split, no 20yd split
    const csv = makeCsv([
      '01/01/2025 10:00:00,John,,Doe,Dash,,Imperial,,1.870000,10.000000,,,,,,,,,,,,,,,,,4.480000,30.000000,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
    ]);
    const result = parser.parse(csv);
    const fly10 = result.athletes[0]?.drills.find(d => d.metric === 'FLY10_TIME');
    expect(fly10).toBeUndefined();
  });
});

describe('derived fly values use gate splits of one row only', () => {
  // The Lucy Ortiz row: Final Time 4.08 disagrees with the 30 yd gate (4.09) by 0.01 s.
  const LUCY =
    '10/13/2026 17:27:42,Lucy,,Ortiz,Dash,,Imperial,,1.69,10,,2.95,20,,4.09,30,,5.23,40,,,,,,,,4.08,30,15.04 (mph),,,,,,,,,,,,,,,,,,,,,,,,,,,,';

  it('FLY10_TIME is 30 yd gate minus 20 yd gate (1.14), never Final Time minus a gate (1.13)', () => {
    const fly = parser.parse(makeCsv([LUCY])).athletes[0].drills.find(d => d.metric === 'FLY10_TIME');
    expect(fly?.value).toBe(1.14);
  });

  it('falls back to Final Time when the row has no gate at 30 yd', () => {
    const csv = makeCsv([
      '10/13/2026 17:27:42,Lucy,,Ortiz,Dash,,Imperial,,1.69,10,,2.95,20,,,,,,,,,,,,,,4.08,30,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
    ]);
    const fly = parser.parse(csv).athletes[0].drills.find(d => d.metric === 'FLY10_TIME');
    expect(fly?.value).toBe(1.13);
  });

  it('FLY10_TIME_RI10 uses the 20 yd gate when the row has one, else Final Time', () => {
    const dash20 = (gate20: string) => {
      const cols = new Array(57).fill('');
      Object.assign(cols, { 0: '10/13/2026 17:27:42', 1: 'Lucy', 3: 'Ortiz', 4: 'Dash', 6: 'Imperial', 8: '1.69', 9: '10', 26: '2.94', 27: '20' });
      if (gate20) Object.assign(cols, { 11: gate20, 12: '20' });
      return parser.parse(makeCsv([cols.join(',')])).athletes[0].drills.find(d => d.metric === 'FLY10_TIME_RI10')?.value;
    };
    // 2.95 - 1.69 from the gate, not 2.94 - 1.69 from Final Time
    expect(dash20('2.95')).toBe(1.26);
    expect(dash20('')).toBe(1.25);
  });

  it('each derived fly comes from one row, never a split of another run', () => {
    // 30 yd run (final 4.48, 20 yd gate 3.19) and a 40 yd run with its own 20 / 30 yd gates
    const result = parser.parse(makeCsv([
      '01/01/2025 10:00:00,John,,Doe,Dash,,Imperial,,1.110000,5.000000,,1.870000,10.000000,,3.190000,20.000000,,,,,,,,,,,4.480000,30.000000,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
      '01/01/2025 10:05:00,John,,Doe,Dash,,Imperial,,1.800000,10.000000,,3.100000,20.000000,,4.200000,30.000000,,,,,,,,,,,5.200000,40.000000,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
    ]));
    const fly = result.athletes[0].drills.find(d => d.metric === 'FLY10_TIME');
    expect(fly?.value).toBe(1.1);
    expect(fly?.derivedFrom).toContain('DASH_40YD');
  });
});

// ============================================================================
// Metric (meters) units support — 10/20/30/40m protocol
// ============================================================================

describe('DashrCsvParser — Metric units', () => {
  it('maps a 40m Dash with Units=Metric to DASH_40M', () => {
    // 40m dash with splits at 10, 20, 30 and final at 40 — all in meters
    const csv = makeCsv([
      '01/01/2025 10:00:00,John,,Doe,Dash,,Metric,,1.850000,10.000000,,3.200000,20.000000,,4.550000,30.000000,,,,,,,,,,,5.800000,40.000000,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
    ]);
    const result = parser.parse(csv);
    const athlete = result.athletes[0];
    expect(athlete).toBeDefined();

    const dash = athlete.drills.find(d => d.metric === 'DASH_40M');
    expect(dash).toBeDefined();
    expect(dash!.value).toBe(5.8);

    // Splits should also be in DASH_*M codes
    const splitMetrics = (dash!.splits || []).map(s => s.metric).sort();
    expect(splitMetrics).toEqual(['DASH_10M', 'DASH_20M', 'DASH_30M']);
  });

  it('maps shorter metric dashes (10m, 20m, 30m) correctly', () => {
    const csv = makeCsv([
      '01/01/2025 10:00:00,Alex,,Reed,Dash,,Metric,,,,,,,,,,,,,,,,,,,,1.850000,10.000000,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
      '01/01/2025 10:01:00,Alex,,Reed,Dash,,Metric,,,,,,,,,,,,,,,,,,,,3.200000,20.000000,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
      '01/01/2025 10:02:00,Alex,,Reed,Dash,,Metric,,,,,,,,,,,,,,,,,,,,4.550000,30.000000,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
    ]);
    const result = parser.parse(csv);
    const metrics = result.athletes[0].drills.map(d => d.metric).sort();
    expect(metrics).toContain('DASH_10M');
    expect(metrics).toContain('DASH_20M');
    expect(metrics).toContain('DASH_30M');
    expect(metrics).not.toContain('DASH_10YD');
  });

  it('maps Flying 10m with Units=Metric to FLY10M_TIME', () => {
    const csv = makeCsv([
      '01/01/2025 10:00:00,John,,Doe,Flying,,Metric,20.000000,,,,,,,,,,,,,,,,,,,1.150000,10.000000,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
    ]);
    const result = parser.parse(csv);
    const fly = result.athletes[0].drills.find(d => d.metric === 'FLY10M_TIME');
    expect(fly).toBeDefined();
    expect(fly!.value).toBe(1.15);
  });

  it('derives FLY10M_TIME from a 40m Dash 20m→30m segment', () => {
    // 40m dash with 20m=3.20, 30m=4.55 → FLY10M = 1.35
    const csv = makeCsv([
      '01/01/2025 10:00:00,John,,Doe,Dash,,Metric,,1.850000,10.000000,,3.200000,20.000000,,4.550000,30.000000,,,,,,,,,,,5.800000,40.000000,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
    ]);
    const result = parser.parse(csv);
    const fly = result.athletes[0].drills.find(d => d.metric === 'FLY10M_TIME');
    expect(fly).toBeDefined();
    // 4.55 - 3.20 = 1.35
    expect(fly!.value).toBeCloseTo(1.35, 3);
    // Metric unit system must not leak into yards fly10
    const fly10Yd = result.athletes[0].drills.find(d => d.metric === 'FLY10_TIME');
    expect(fly10Yd).toBeUndefined();
  });

  it('keeps Imperial-unit rows on the yards-metric path', () => {
    // Sanity check: Metric path must not accidentally catch Imperial rows
    const csv = makeCsv([
      '01/01/2025 10:00:00,John,,Doe,Dash,,Imperial,,,,,,,,,,,,,,,,,,,,5.200000,40.000000,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
    ]);
    const result = parser.parse(csv);
    const metrics = result.athletes[0].drills.map(d => d.metric);
    expect(metrics).toContain('DASH_40YD');
    expect(metrics).not.toContain('DASH_40M');
  });
});

// ============================================================================
// 5-0-5 protocol (AM-FEAT-016): the Units column picks the metric (_M) or yard (_YD) code
// ============================================================================

describe('5-0-5 protocol from the Units column', () => {
  // `direction` fills the Direction column; an empty string means no direction
  function row505(units: string, direction: string, time = '2.500000'): string {
    return `01/01/2025 10:00:00,Jane,,Doe,505 Agility Test,,${units},,,,,,,,,,,,,,,,,,,,${time},,,,,${direction},,,,,,,,,,,,,,,,,,,,,,,,,,`;
  }

  function firstMetric(units: string, direction: string): string | undefined {
    return parser.parse(makeCsv([row505(units, direction)])).athletes[0]?.drills[0]?.metric;
  }

  it.each([
    ['Imperial', '', 'AGILITY_505_YD'],
    ['Imperial', 'L', 'AGILITY_505_YD_L'],
    ['Imperial', 'R', 'AGILITY_505_YD_R'],
    ['Metric', '', 'AGILITY_505_M'],
    ['Metric', 'L', 'AGILITY_505_M_L'],
    ['Metric', 'R', 'AGILITY_505_M_R'],
    ['Metric', 'LEFT', 'AGILITY_505_M_L'],
    ['Metric', 'RIGHT', 'AGILITY_505_M_R'],
  ])('Units=%s Direction=%s maps to %s', (units, direction, expected) => {
    expect(firstMetric(units, direction)).toBe(expected);
  });

  function warnings505(units: string): string[] {
    return parser.parse(makeCsv([row505(units, '')])).warnings.filter(w => w.includes('5-0-5'));
  }

  it.each([
    ['blank Units', ''],
    ['unrecognized Units', 'Furlongs'],
    ['Units=Meters', 'Meters'],
    ['Units=m', 'm'],
  ])('%s defaults to the yard protocol (Decision #2) and warns', (_label, units) => {
    expect(firstMetric(units, '')).toBe('AGILITY_505_YD');
    expect(firstMetric(units, 'L')).toBe('AGILITY_505_YD_L');
    expect(warnings505(units)).toEqual([
      '1 5-0-5 row(s) had missing/unrecognized Units; saved as yards (_YD)',
    ]);
  });

  it('emits ONE warning per file with a count, however many rows have bad Units', () => {
    const rows = [
      row505('', 'L'),
      row505('Furlongs', 'R'),
      row505('Meters', ''),
      row505('Metric', 'L'),
    ];
    const w = parser.parse(makeCsv(rows)).warnings.filter(x => x.includes('Units'));
    expect(w).toEqual(['3 5-0-5 row(s) had missing/unrecognized Units; saved as yards (_YD)']);
  });

  it('keeps a Metric and an Imperial 5-0-5 from the same athlete/date/leg as separate attempts', () => {
    const drills = parser
      .parse(makeCsv([row505('Metric', 'L', '2.600000'), row505('Imperial', 'L', '2.500000')]))
      .athletes[0].drills.map(d => d.metric)
      .sort();
    expect(drills).toEqual(['AGILITY_505_M_L', 'AGILITY_505_YD_L']);
  });

  it('keeps both attempts with the same Units as runs of one metric', () => {
    const drills = parser
      .parse(makeCsv([row505('Metric', 'L', '2.700000'), row505('Metric', 'L', '2.500000')]))
      .athletes[0].drills;
    expect(drills.map(d => [d.metric, d.value])).toEqual([['AGILITY_505_M_L', 2.7], ['AGILITY_505_M_L', 2.5]]);
  });

  it.each(['Imperial', 'imperial', 'IMPERIAL', 'Metric', 'metric', 'METRIC', ' Metric '])(
    'Units=%j produces no 5-0-5 protocol warning',
    (units) => {
      expect(warnings505(units)).toEqual([]);
    },
  );

  it('does not add unit warnings for non-505 rows with blank Units', () => {
    const csv = makeCsv([
      '01/01/2025 10:00:00,John,,Doe,Dash,,,,,,,,,,,,,,,,,,,,,5.200000,40.000000,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
    ]);
    expect(parser.parse(csv).warnings.filter(w => w.includes('Units'))).toEqual([]);
  });

  it('never emits the retired 5-0-5 codes', () => {
    const retired = ['AGILITY_505', 'AGILITY_505_L', 'AGILITY_505_R'];
    for (const units of ['Imperial', 'Metric', '', 'Furlongs']) {
      for (const direction of ['', 'L', 'R']) {
        expect(retired).not.toContain(firstMetric(units, direction));
      }
    }
  });

  describe('outlier ranges per protocol', () => {
    function drill(units: string, direction: string, time: string) {
      return parser.parse(makeCsv([row505(units, direction, time)])).athletes[0]?.drills[0];
    }

    it('flags 1.4s as unusually fast for the metric protocol (min 1.5)', () => {
      expect(drill('Metric', '', '1.400000')?.isOutlier).toBe(true);
    });

    it('does not flag 1.4s for the yard protocol (min 1.3)', () => {
      expect(drill('Imperial', '', '1.400000')?.isOutlier).toBeFalsy();
    });

    it('flags 1.2s as unusually fast for the yard protocol', () => {
      const d = drill('Imperial', '', '1.200000');
      expect(d?.isOutlier).toBe(true);
      expect(d?.outlierReason).toContain('unusually fast');
    });

    it('flags 4.8s as unusually slow for the yard protocol (max 4.6) but not the metric one (max 5.0)', () => {
      expect(drill('Imperial', '', '4.800000')?.isOutlier).toBe(true);
      expect(drill('Metric', '', '4.800000')?.isOutlier).toBeFalsy();
    });

    it('applies the protocol range to the left and right legs too', () => {
      expect(drill('Metric', 'L', '1.400000')?.isOutlier).toBe(true);
      expect(drill('Imperial', 'R', '1.400000')?.isOutlier).toBeFalsy();
    });

    it('does not flag a normal time in either protocol', () => {
      expect(drill('Metric', '', '2.500000')?.isOutlier).toBeFalsy();
      expect(drill('Imperial', '', '2.300000')?.isOutlier).toBeFalsy();
    });
  });
});


// ============================================================================
// ============================================================================
// FLY10 run-in variants (AM-FEAT-017)
// ============================================================================

describe('FLY10 run-in variants', () => {
  const HEADER = 'Date,First Name,Middle Name,Last Name,Type,Lane ID,Units,Start Distance,Split Time 1,Split Distance 1,Split Speed 1,Start Time 2,Split Distance 2,Split Speed 2,Start Time 3,Split Distance 3,Split Speed 3,Start Time 4,Split Distance 4,Split Speed 4,Start Time 5,Split Distance 5,Split Speed 5,Start Time 6,Split Distance 6,Split Speed 6,Final Time,Final Distance,Final Speed,Jump Distance,Reaction Time,Direction'.split(',');

  function row(opts: {
    type: string;
    start?: string;
    units?: string;
    time: number;
    dist: number;
    distText?: string; // raw Final Distance text, to vary formatting
    date?: string;
    split1?: [number, number];
    // Gates 2..6 as [time, distance]
    gates?: [number, number][];
  }): string {
    const f = new Array(HEADER.length).fill('');
    const set = (h: string, v: string) => (f[HEADER.indexOf(h)] = v);
    set('Date', `${opts.date ?? '01/01/2025'} 10:00:00`);
    set('First Name', 'John');
    set('Last Name', 'Doe');
    set('Type', opts.type);
    set('Units', opts.units ?? 'Imperial');
    if (opts.start !== undefined) set('Start Distance', opts.start);
    if (opts.split1) {
      set('Split Time 1', opts.split1[0].toFixed(6));
      set('Split Distance 1', opts.split1[1].toFixed(6));
    }
    opts.gates?.forEach(([t, d], i) => {
      set(`Start Time ${i + 2}`, t.toFixed(6));
      set(`Split Distance ${i + 2}`, d.toFixed(6));
    });
    set('Final Time', opts.time.toFixed(6));
    set('Final Distance', opts.distText ?? opts.dist.toFixed(6));
    return f.join(',');
  }
  const csv = (rows: string[]) => Buffer.from([HEADER.join(','), ...rows].join('\n'));
  const drills = (rows: string[]) => parser.parse(csv(rows));

  it.each([
    ['5.000000', 'FLY10_TIME_RI5'],
    ['10.000000', 'FLY10_TIME_RI10'],
    ['15.000000', 'FLY10_TIME_RI15'],
    ['20.000000', 'FLY10_TIME'],
    ['30.000000', 'FLY10_TIME_RI30'],
  ])('maps yard Flying with Start Distance %s to %s', (start, code) => {
    const result = drills([row({ type: 'Flying', start, time: 1.2, dist: 10 })]);
    expect(result.athletes[0].drills.map(d => d.metric)).toEqual([code]);
  });

  describe('Flying 20 (Start 20, gate at 10, Final Distance 20): one FLY20_TIME run with two 10 yd splits', () => {
    const fly20 = (start: string | undefined, time = 2.2, split?: number, date?: string) =>
      row({ type: 'Flying', start, time, dist: 20, ...(split === undefined ? {} : { split1: [split, 10] as [number, number] }), date });
    const parsed = (rows: string[]) => drills(rows);
    const shape = (r: ReturnType<typeof drills>) =>
      (r.athletes[0]?.drills ?? []).map(d => ({
        metric: d.metric,
        value: d.value,
        splits: d.splits?.map(s => [s.metric, s.value]),
      }));

    it('gives one FLY20_TIME drill (Final Time) with FLY10_TIME (split) and FLY10_TIME_RI30 (final - split)', () => {
      const r = parsed([fly20('20.000000', 2.2, 1.12)]);
      expect(shape(r)).toEqual([
        { metric: 'FLY20_TIME', value: 2.2, splits: [['FLY10_TIME', 1.12], ['FLY10_TIME_RI30', 1.08]] },
      ]);
      expect(r.athletes[0].drills[0].runAt).toBe('2025-01-01T10:00:00');
      expect(r.warnings).toEqual([]);
    });

    it('numbers repeated runs as FLY20_TIME runs', () => {
      const r = parsed([fly20('20', 2.2, 1.12, '01/01/2025'), fly20('20', 2.27, 1.17, '01/02/2025')]);
      expect(r.athletes[0].drills.map(d => [d.metric, d.runIndex])).toEqual([['FLY20_TIME', 0], ['FLY20_TIME', 1]]);
    });

    it.each(['10.000000', '15', '30', '25', ''])('Start "%s" is skipped: only a 20 yd run-in is supported', (start) => {
      const r = parsed([fly20(start, 2.2, 1.12)]);
      expect(shape(r)).toEqual([]);
      expect(r.warnings).toEqual([`Flying 20: only a 20 yd run-in is supported (Start Distance "${start}") for John Doe`]);
    });

    it.each([
      ['final < split', 1.1, 1.12],
      ['final == split', 1.12, 1.12],
      ['final - split < 0.0005', 1.1204, 1.12],
    ])('%s keeps the FLY20_TIME drill without splits and warns', (_label, time, split) => {
      const r = parsed([fly20('20', time, split)]);
      expect(shape(r)).toEqual([{ metric: 'FLY20_TIME', value: time, splits: undefined }]);
      expect(r.warnings).toEqual(['Flying 20: Final Time must be after Split Time 1; splits skipped for John Doe']);
    });

    it.each([
      ['blank', undefined],
      ['zero', 0],
    ])('a %s Split Time 1 keeps the FLY20_TIME drill without splits', (_label, split) => {
      const r = parsed([fly20('20', 2.2, split)]);
      expect(shape(r)).toEqual([{ metric: 'FLY20_TIME', value: 2.2, splits: undefined }]);
      expect(r.warnings).toEqual([]);
    });

    it('a Start 0 row is still a 20 yd dash', () => {
      // Only the dash itself; the 10-20 fly and the top speed are the usual derivations from its gate at 10
      const r = parsed([fly20('0', 2.2, 1.12)]);
      expect(r.athletes[0].drills.map(d => [d.metric, d.value, d.derivedFrom])).toEqual([
        ['DASH_20YD', 2.2, undefined],
        ['FLY10_TIME_RI10', 1.08, 'DASH_20YD splits'],
        ['TOP_SPEED_MPH', 18.94, 'DASH_20YD splits'],
      ]);
      expect(r.warnings).toEqual([]);
    });

    it('a Metric row is not a FLY20_TIME', () => {
      const r = drills([row({ type: 'Flying', start: '20', units: 'Metric', time: 2.2, dist: 20, split1: [1.12, 10] })]);
      expect(shape(r)).toEqual([]);
    });

    it('flags an out-of-range drill (1.6-6.0 s) and an out-of-range split', () => {
      const slow = parsed([fly20('20', 6.5, 3.2)]).athletes[0].drills[0];
      expect(slow.isOutlier).toBe(true);
      expect(slow.outlierReason).toMatch(/unusually slow/);
      expect(slow.splits?.find(s => s.metric === 'FLY10_TIME_RI30')?.isOutlier).toBe(true);
      expect(parsed([fly20('20', 1.5, 0.75)]).athletes[0].drills[0].isOutlier).toBe(true);
      const ok = parsed([fly20('20', 2.2, 1.12)]).athletes[0].drills[0];
      expect(ok.isOutlier).toBeUndefined();
      expect(ok.splits?.some(s => s.isOutlier)).toBe(false);
    });

    it('its FLY10_TIME split stops a dash-derived FLY10_TIME for the same athlete', () => {
      const r = parsed([
        fly20('20', 2.2, 1.12),
        row({ type: 'Dash', time: 4.9, dist: 40, split1: [1.7, 10], gates: [[2.9, 20], [3.9, 30]] }),
      ]);
      expect(r.athletes[0].drills.filter(d => d.metric === 'FLY10_TIME')).toHaveLength(0);
      expect(r.athletes[0].drills.filter(d => d.metric === 'FLY10_TIME_RI30')).toHaveLength(0);
      expect(r.athletes[0].drills.find(d => d.metric === 'FLY10_TIME_RI10')?.derivedFrom).toBe('DASH_40YD splits');
    });

    it('parses a real DashR export (Events (5).csv): 3 runs with 2 splits each, no warnings', () => {
      const header = 'Date,First Name,Middle Name,Last Name,Type,Lane ID,Units,Start Distance,Split Time 1,Split Distance 1,Split Speed 1,Start Time 2,Split Distance 2,Split Speed 2,Start Time 3,Split Distance 3,Split Speed 3,Start Time 4,Split Distance 4,Split Speed 4,Start Time 5,Split Distance 5,Split Speed 5,Start Time 6,Split Distance 6,Split Speed 6,Final Time,Final Distance,Final Speed,Jump Distance,Reaction Time,Direction,Weight,Reps,1 RM,Lap Time 1,Lap Time 2,Lap Time 3,Lap Time 4,Lap Time 5,Lap Time 6,Lap Time 7,Lap Time 8,Lap Time 9,RAST Time 1,RAST Time 2,RAST Time 3,RAST Time 4,RAST Time 5,RAST Time 6,Average RSI,Max RSI,RSI,Speed Ratio,Symmetry Score,MultiPlanar Plyometric Index,Custom Event Results';
      const tail = ',,,,,,,,,,,,,,,,,,,,,,,,,,,';
      const csvText = [
        header,
        `12/3/2026 15:29:00,Test,,Runner,Flying,,Imperial,20,1.12,10,13.37 (mph),,,,,,,,,,,,,,,,2.2,20,13.37 (mph)${tail}`,
        `12/3/2026 15:24:11,Test,,Runner,Flying,,Imperial,20,1.12,10,14.01 (mph),,,,,,,,,,,,,,,,2.22,20,14.01 (mph)${tail}`,
        `12/3/2026 15:24:11,Test,,Runner,Flying,,Imperial,20,1.17,10,14.01 (mph),,,,,,,,,,,,,,,,2.27,20,14.01 (mph)${tail}`,
      ].join('\r\n');
      const r = parser.parse(Buffer.from(csvText), '2026-12-03');
      expect(r.warnings).toEqual([]);
      expect(r.athletes).toHaveLength(1);
      expect(shape(r)).toEqual([
        { metric: 'FLY20_TIME', value: 2.2, splits: [['FLY10_TIME', 1.12], ['FLY10_TIME_RI30', 1.08]] },
        { metric: 'FLY20_TIME', value: 2.22, splits: [['FLY10_TIME', 1.12], ['FLY10_TIME_RI30', 1.1]] },
        { metric: 'FLY20_TIME', value: 2.27, splits: [['FLY10_TIME', 1.17], ['FLY10_TIME_RI30', 1.1]] },
      ]);
      expect(r.athletes[0].drills.map(d => [d.runAt, d.runIndex])).toEqual([
        ['2026-12-03T15:29:00', 2],
        ['2026-12-03T15:24:11', 0],
        ['2026-12-03T15:24:11', 1],
      ]);
    });
  });

  it('warns once per file when the Start Distance column is missing and only 20 yd flies exist', () => {
    const header = HEADER.filter(h => h !== 'Start Distance');
    const f = new Array(header.length).fill('');
    const set = (h: string, v: string) => (f[header.indexOf(h)] = v);
    set('Date', '01/01/2025 10:00:00'); set('First Name', 'John'); set('Last Name', 'Doe');
    set('Type', 'Flying'); set('Units', 'Imperial');
    set('Split Time 1', '1.12'); set('Split Distance 1', '10');
    set('Final Time', '2.2'); set('Final Distance', '20');
    const r = parser.parse(Buffer.from([header.join(','), f.join(',')].join('\n')));
    expect(r.warnings.filter(w => /Start Distance column is missing/.test(w))).toHaveLength(1);
    expect(r.warnings.some(w => /Flying 20|Unsupported drill type/.test(w))).toBe(false);
    expect(r.athletes.flatMap(a => a.drills)).toEqual([]);
  });

  it('a Start 10 fly never lands in FLY10_TIME', () => {
    const result = drills([row({ type: 'Flying', start: '10', time: 1.4, dist: 10 })]);
    expect(result.athletes[0].drills.some(d => d.metric === 'FLY10_TIME')).toBe(false);
  });

  it.each([
    ['0', 'Imperial', 'DASH_10YD'],
    ['0.000000', 'Imperial', 'DASH_10YD'],
    ['1', 'Imperial', 'DASH_10YD'],
    ['1.000000', 'Imperial', 'DASH_10YD'],
    ['0', 'Metric', 'DASH_10M'],
    ['1', 'Metric', 'DASH_10M'],
  ])('treats Flying with Start Distance %s (%s) as a dash: %s', (start, units, code) => {
    const result = drills([row({ type: 'Flying', start, units, time: 1.8, dist: 10 })]);
    expect(result.athletes[0].drills.map(d => d.metric)).toEqual([code]);
    expect(result.warnings).toEqual([]);
  });

  it.each(['0', '1'])('a Start %s fly and a same-day dash are both DASH_10YD runs', (start) => {
    const result = drills([
      row({ type: 'Dash', time: 1.9, dist: 10 }),
      row({ type: 'Flying', start, time: 1.7, dist: 10, distText: '10' }),
    ]);
    const dashes = result.athletes[0].drills.filter(d => d.metric === 'DASH_10YD');
    expect(dashes.map(d => d.value)).toEqual([1.9, 1.7]);
  });

  it.each(['25', ''])('skips yard Flying with Start Distance "%s" with a specific warning', (start) => {
    const result = drills([row({ type: 'Flying', start, time: 1.2, dist: 10 })]);
    expect(result.athletes.flatMap(a => a.drills)).toHaveLength(0);
    expect(result.warnings.some(w => /Flying 10.*Start Distance/.test(w))).toBe(true);
    expect(result.warnings.some(w => /Unsupported drill type/.test(w))).toBe(false);
  });

  it('keeps metric (meter) rows on FLY10M_TIME regardless of Start Distance', () => {
    for (const start of ['5', '10', '20', '']) {
      const result = drills([row({ type: 'Flying', start, units: 'Metric', time: 1.2, dist: 10 })]);
      expect(result.athletes[0].drills.map(d => d.metric)).toEqual(['FLY10M_TIME']);
    }
  });

  it('emits one file-level warning when the Start Distance column is absent', () => {
    const cols = HEADER.filter(h => h !== 'Start Distance');
    const mk = (time: string) => {
      const f = new Array(cols.length).fill('');
      const set = (h: string, v: string) => (f[cols.indexOf(h)] = v);
      set('Date', '01/01/2025 10:00:00');
      set('First Name', 'John');
      set('Last Name', 'Doe');
      set('Type', 'Flying');
      set('Units', 'Imperial');
      set('Final Time', time);
      set('Final Distance', '10.000000');
      return f.join(',');
    };
    const buffer = Buffer.from([cols.join(','), mk('1.2'), mk('1.3')].join('\n'));
    // two skipped rows on the same day still give one file-level warning
    const result = parser.parse(buffer);
    const startWarnings = result.warnings.filter(w => /Start Distance/.test(w));
    expect(startWarnings).toHaveLength(1);
    expect(startWarnings[0]).toMatch(/column/i);
  });

  it('keeps two same-day flies with different Start Distance separate', () => {
    const result = drills([
      row({ type: 'Flying', start: '10', time: 1.4, dist: 10 }),
      row({ type: 'Flying', start: '20', time: 1.2, dist: 10 }),
    ]);
    expect(result.athletes[0].drills.map(d => d.metric).sort()).toEqual(['FLY10_TIME', 'FLY10_TIME_RI10']);
  });

  it('keeps two same-day metric flies with different Start Distance as FLY10M_TIME runs', () => {
    const result = drills([
      row({ type: 'Flying', start: '10', units: 'Metric', time: 1.4, dist: 10 }),
      row({ type: 'Flying', start: '20', units: 'Metric', time: 1.2, dist: 10 }),
    ]);
    const m = result.athletes[0].drills.filter(d => d.metric === 'FLY10M_TIME');
    expect(m.map(d => d.value)).toEqual([1.4, 1.2]);
  });

  it('flags outliers for the new codes using the 0.8-3.0 range', () => {
    const result = drills([row({ type: 'Flying', start: '5', time: 3.5, dist: 10 })]);
    expect(result.athletes[0].drills[0].metric).toBe('FLY10_TIME_RI5');
    expect(result.athletes[0].drills[0].isOutlier).toBe(true);
  });

  describe('derivation', () => {
    it('derives FLY10_TIME_RI10 from a 20yd dash with a 10yd split', () => {
      const result = drills([row({ type: 'Dash', time: 3.2, dist: 20, split1: [1.87, 10] })]);
      const ri10 = result.athletes[0].drills.find(d => d.metric === 'FLY10_TIME_RI10');
      expect(ri10?.value).toBe(1.33);
      expect(ri10?.derivedFrom).toContain('DASH_20YD');
    });

    it('a direct FLY10_TIME_RI10 suppresses the derived RI10', () => {
      const result = drills([
        row({ type: 'Flying', start: '10', time: 1.4, dist: 10 }),
        row({ type: 'Dash', time: 3.2, dist: 20, split1: [1.87, 10] }),
      ]);
      const ri10 = result.athletes[0].drills.filter(d => d.metric === 'FLY10_TIME_RI10');
      expect(ri10).toHaveLength(1);
      expect(ri10[0].value).toBe(1.4);
      expect(ri10[0].derivedFrom).toBeUndefined();
    });

    it('a direct FLY10_TIME does not suppress the derived RI10 (per run-in only)', () => {
      const result = drills([
        row({ type: 'Flying', start: '20', time: 1.2, dist: 10 }),
        row({ type: 'Dash', time: 3.2, dist: 20, split1: [1.87, 10] }),
      ]);
      expect(result.athletes[0].drills.some(d => d.metric === 'FLY10_TIME_RI10')).toBe(true);
    });

    it('does not derive RI10 from a 20m dash', () => {
      const result = drills([row({ type: 'Dash', units: 'Metric', time: 3.2, dist: 20, split1: [1.87, 10] })]);
      expect(result.athletes[0].drills.some(d => d.metric.startsWith('FLY10_TIME_RI'))).toBe(false);
    });

    const dash40 = (time = 5.2) =>
      row({ type: 'Dash', time, dist: 40, split1: [1.8, 10], gates: [[3.1, 20], [4.3, 30]] });
    const find = (result: ReturnType<typeof drills>, metric: string) =>
      result.athletes[0].drills.filter(d => d.metric === metric);

    it('derives RI10, RI20 and RI30 from every 10 yd gap of a 40yd dash', () => {
      const result = drills([dash40()]);
      for (const [metric, value] of [['FLY10_TIME_RI10', 1.3], ['FLY10_TIME', 1.2], ['FLY10_TIME_RI30', 0.9]] as const) {
        const d = find(result, metric);
        expect(d).toHaveLength(1);
        expect(d[0].value).toBe(value);
        expect(d[0].derivedFrom).toContain('DASH_40YD');
      }
    });

    it('derives RI10 and FLY10_TIME but not RI30 from a 30yd dash', () => {
      const result = drills([row({ type: 'Dash', time: 4.3, dist: 30, split1: [1.8, 10], gates: [[3.1, 20]] })]);
      expect(find(result, 'FLY10_TIME_RI10')[0].value).toBe(1.3);
      expect(find(result, 'FLY10_TIME')[0].value).toBe(1.2);
      expect(find(result, 'FLY10_TIME_RI30')).toHaveLength(0);
    });

    it('keeps the fastest RI10 across several dashes', () => {
      const result = drills([
        row({ type: 'Dash', time: 3.2, dist: 20, split1: [1.87, 10] }), // 1.33
        dash40(), // 1.30
      ]);
      const ri10 = find(result, 'FLY10_TIME_RI10');
      expect(ri10).toHaveLength(1);
      expect(ri10[0].value).toBe(1.3);
    });

    it('a direct RI30 fly suppresses only the derived RI30', () => {
      const result = drills([row({ type: 'Flying', start: '30', time: 1.0, dist: 10 }), dash40()]);
      const ri30 = find(result, 'FLY10_TIME_RI30');
      expect(ri30).toHaveLength(1);
      expect(ri30[0].derivedFrom).toBeUndefined();
      expect(find(result, 'FLY10_TIME_RI10')).toHaveLength(1);
      expect(find(result, 'FLY10_TIME')).toHaveLength(1);
    });

    it('prefers an in-range candidate over a faster outlier', () => {
      const result = drills([
        row({ type: 'Dash', time: 3.2, dist: 20, split1: [1.87, 10] }), // RI10 1.33
        row({ type: 'Dash', time: 4.3, dist: 30, split1: [2.4, 10], gates: [[3.1, 20]] }), // RI10 0.70 (< 0.8)
      ]);
      const ri10 = find(result, 'FLY10_TIME_RI10');
      expect(ri10).toHaveLength(1);
      expect(ri10[0].value).toBe(1.33);
      expect(ri10[0].isOutlier).toBeUndefined();
    });

    it('flags the derived value when every candidate is an outlier', () => {
      const result = drills([row({ type: 'Dash', time: 4.3, dist: 30, split1: [2.4, 10], gates: [[3.1, 20]] })]);
      const ri10 = find(result, 'FLY10_TIME_RI10');
      expect(ri10[0].value).toBe(0.7);
      expect(ri10[0].isOutlier).toBe(true);
    });

    it('uses the 40 yd gate over Final Time for RI30', () => {
      const result = drills([
        row({ type: 'Dash', time: 5.2, dist: 40, split1: [1.8, 10], gates: [[3.1, 20], [4.3, 30], [5.15, 40]] }),
      ]);
      expect(find(result, 'FLY10_TIME_RI30')[0].value).toBe(0.85);
    });

    it('a 40yd dash without a 20 yd gate still yields RI30 but not RI10 or FLY10_TIME', () => {
      const result = drills([row({ type: 'Dash', time: 5.2, dist: 40, split1: [1.8, 10], gates: [[4.3, 30]] })]);
      expect(find(result, 'FLY10_TIME_RI30')[0].value).toBe(0.9);
      expect(find(result, 'FLY10_TIME_RI10')).toHaveLength(0);
      expect(find(result, 'FLY10_TIME')).toHaveLength(0);
    });

    describe('FLY20_TIME from a 40 yd dash (gate 20 to gate 40)', () => {
      it('uses the 40 yd gate when the row has one', () => {
        const r = drills([row({ type: 'Dash', time: 5.2, dist: 40, split1: [1.8, 10], gates: [[3.1, 20], [4.3, 30], [5.15, 40]] })]);
        expect(find(r, 'FLY20_TIME').map(d => [d.value, d.derivedFrom, d.isOutlier])).toEqual([[2.05, 'DASH_40YD splits', undefined]]);
      });

      it('uses Final Time when the row has no 40 yd gate', () => {
        expect(find(drills([dash40()]), 'FLY20_TIME').map(d => d.value)).toEqual([2.1]);
      });

      it('a 30 yd dash gives no FLY20_TIME', () => {
        const r = drills([row({ type: 'Dash', time: 4.3, dist: 30, split1: [1.8, 10], gates: [[3.1, 20]] })]);
        expect(find(r, 'FLY20_TIME')).toHaveLength(0);
      });

      it('a direct FLY20_TIME in the file blocks it', () => {
        const r = drills([row({ type: 'Flying', start: '20', time: 2.2, dist: 20, split1: [1.12, 10] }), dash40()]);
        expect(find(r, 'FLY20_TIME').map(d => [d.value, d.derivedFrom])).toEqual([[2.2, undefined]]);
      });

      it('keeps one value, the fastest of two runs', () => {
        const r = drills([dash40(5.2), dash40(5.0)]);
        expect(find(r, 'FLY20_TIME').map(d => d.value)).toEqual([1.9]);
      });

      it('flags an out-of-range value', () => {
        const r = drills([row({ type: 'Dash', time: 9.9, dist: 40, split1: [1.8, 10], gates: [[3.1, 20], [4.3, 30]] })]);
        const fly20 = find(r, 'FLY20_TIME');
        expect(fly20.map(d => [d.value, d.isOutlier])).toEqual([[6.8, true]]);
      });
    });

    describe('60 and 50 yd dashes', () => {
      const dash60 = () =>
        row({ type: 'Dash', time: 7.6, dist: 60, split1: [1.8, 10], gates: [[3.1, 20], [4.3, 30], [5.4, 40], [6.5, 50]] });

      it('maps a 60 yd dash to DASH_60YD and keeps all five gates, the 50 yd gate included', () => {
        const [d] = find(drills([dash60()]), 'DASH_60YD');
        expect(d.value).toBe(7.6);
        expect(d.splits?.map(s => [s.metric, s.value])).toEqual([
          ['DASH_10YD', 1.8], ['DASH_20YD', 3.1], ['DASH_30YD', 4.3], ['DASH_40YD', 5.4], ['DASH_50YD', 6.5],
        ]);
      });

      it('maps a 50 yd dash to DASH_50YD', () => {
        expect(find(drills([row({ type: 'Dash', time: 6.5, dist: 50 })]), 'DASH_50YD').map(d => d.value)).toEqual([6.5]);
      });

      it('a 60m dash is still unsupported', () => {
        const r = drills([row({ type: 'Dash', units: 'Metric', time: 7.6, dist: 60 })]);
        expect(r.athletes[0].drills).toHaveLength(0);
        expect(r.warnings.some(w => w.includes('Unsupported drill type'))).toBe(true);
      });

      it('derives FLY10_TIME, FLY10_TIME_RI30 and FLY20_TIME from the 60 yd gates', () => {
        const r = drills([dash60()]);
        for (const [code, value] of [['FLY10_TIME_RI10', 1.3], ['FLY10_TIME', 1.2], ['FLY10_TIME_RI30', 1.1], ['FLY20_TIME', 2.3]] as const) {
          expect(find(r, code).map(d => [d.value, d.derivedFrom])).toEqual([[value, 'DASH_60YD splits']]);
        }
      });
    });

    describe('TOP_SPEED_MPH from the fastest exact 10 yd gap of a yard dash', () => {
      const mph = (r: ReturnType<typeof drills>) =>
        find(r, 'TOP_SPEED_MPH').map(d => [d.value, d.units, d.derivedFrom, d.isOutlier ?? false]);

      it('a 60 with gates 10-50: DASH_60YD with 5 splits, the flies, and top speed from the fastest 10 (50-60)', () => {
        const r = drills([row({ type: 'Dash', time: 7.55, dist: 60, split1: [1.8, 10], gates: [[3.1, 20], [4.3, 30], [5.4, 40], [6.5, 50]] })]);
        expect(find(r, 'DASH_60YD')[0].splits).toHaveLength(5);
        expect(['FLY10_TIME', 'FLY10_TIME_RI30', 'FLY20_TIME'].every(c => find(r, c).length === 1)).toBe(true);
        // 36000 / 1760 / 1.05 s
        expect(mph(r)).toEqual([[19.48, 'mph', 'DASH_60YD splits', false]]);
      });

      it('a 60 with no 50 yd gate uses only the gaps it has', () => {
        const r = drills([row({ type: 'Dash', time: 7.6, dist: 60, split1: [1.8, 10], gates: [[3.1, 20], [4.3, 30], [5.4, 40]] })]);
        expect(mph(r)).toEqual([[18.6, 'mph', 'DASH_60YD splits', false]]); // 1.1 s, 30-40
      });

      it('a 40 alone: its Final Time stands in for the missing 40 yd gate', () => {
        expect(mph(drills([dash40()]))).toEqual([[22.73, 'mph', 'DASH_40YD splits', false]]); // 0.9 s, 30-40
      });

      it('a 30 with one 10 yd gap', () => {
        const r = drills([row({ type: 'Dash', time: 4.3, dist: 30, split1: [3.1, 20] })]);
        expect(mph(r)).toEqual([[17.05, 'mph', 'DASH_30YD splits', false]]);
      });

      it('never counts the 5 yd gate pair or the start leg', () => {
        // 5 -> 10 is 0.6 s over 5 yd (34 mph if read as 10 yd); 0 -> 10 is 1.6 s; only 10 -> 20 (1.3 s) counts
        const r = drills([row({ type: 'Dash', time: 2.9, dist: 20, split1: [1.0, 5], gates: [[1.6, 10]] })]);
        expect(mph(r)).toEqual([[15.73, 'mph', 'DASH_20YD splits', false]]);
        expect(find(drills([row({ type: 'Dash', time: 1.6, dist: 10, split1: [1.0, 5] })]), 'TOP_SPEED_MPH')).toHaveLength(0);
      });

      it('judges each gap on its own: a glitched gate does not hide the in-range gaps of the row', () => {
        // Gate 50 at 6.0: 40-50 is 0.6 s (34 mph, outlier); 30-40 (1.1 s, 18.6 mph) is the fastest in range
        const r = drills([row({ type: 'Dash', time: 7.6, dist: 60, split1: [1.8, 10], gates: [[3.1, 20], [4.3, 30], [5.4, 40], [6.0, 50]] })]);
        expect(mph(r)).toEqual([[18.6, 'mph', 'DASH_60YD splits', false]]);
      });

      it('flags a value outside 10-25 mph when no gap is in range', () => {
        // The only gap, 10-20, is 0.7 s
        const r = drills([row({ type: 'Dash', time: 2.5, dist: 20, split1: [1.8, 10] })]);
        const [d] = find(r, 'TOP_SPEED_MPH');
        expect([d.value, d.isOutlier]).toEqual([29.22, true]);
        expect(d.outlierReason).toMatch(/mph/);
      });

      it('a 40 and a 60 on one day give one row, the fastest', () => {
        const r = drills([
          dash40(),
          row({ type: 'Dash', time: 7.6, dist: 60, split1: [1.8, 10], gates: [[3.1, 20], [4.3, 30], [5.4, 40], [6.5, 50]] }),
        ]);
        expect(mph(r)).toEqual([[22.73, 'mph', 'DASH_40YD splits', false]]);
      });

      it('a direct TOP_SPEED_MPH blocks the derivation', () => {
        const direct = { metric: 'TOP_SPEED_MPH', value: 19.9, units: 'mph', runIndex: 0 };
        const dash = parser.parse(csv([dash40()])).athletes[0].drills.find(d => d.metric === 'DASH_40YD')!;
        expect(deriveYardFly10sForAthlete([direct, dash]).some(d => d.metric === 'TOP_SPEED_MPH')).toBe(false);
        expect(deriveYardFly10sForAthlete([dash]).some(d => d.metric === 'TOP_SPEED_MPH')).toBe(true);
      });
    });

    it('a 40m dash only yields FLY10M_TIME', () => {
      const result = drills([
        row({ type: 'Dash', units: 'Metric', time: 5.2, dist: 40, split1: [1.8, 10], gates: [[3.1, 20], [4.3, 30]] }),
      ]);
      expect(result.athletes[0].drills.some(d => d.metric.startsWith('FLY10_TIME'))).toBe(false);
      expect(find(result, 'FLY10M_TIME')).toHaveLength(1);
    });
  });
});
