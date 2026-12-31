import { useState } from 'react';
import { Scatter } from 'react-chartjs-2';
import type { Plugin } from 'chart.js';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useScatter, useTeamOptions } from '@/lib/run-comparison-api';
import { segmentMph } from '@/utils/fly-runs';
import { AGE_BANDS, median, MEDIAN_MIN_ATHLETES, quadrant, type Measure } from '@/utils/run-comparison';
import { Choice } from './Choice';
import { shortDate } from './SplitTable';

const initials = (name: string) => name.split(/\s+/).filter(Boolean).map(w => w[0]).slice(0, 2).join('').toUpperCase();
const mph = (seconds: number) => segmentMph(10, seconds, 'YD')!;

const initialsPlugin: Plugin<'scatter'> = {
  id: 'initials',
  afterDatasetsDraw(chart) {
    const { ctx } = chart;
    ctx.save();
    ctx.font = '600 10px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffffff';
    chart.getDatasetMeta(0).data.forEach((point, i) => {
      const raw = chart.data.datasets[0].data[i] as unknown as { name: string };
      ctx.fillText(initials(raw.name), point.x, point.y);
    });
    ctx.restore();
  },
};

/** 0–10 yd against 10 yd fly speed, one dot per athlete. Yards only: a 10 m fly has no known run-in. */
export function ScatterView({ organizationId, measure }: { organizationId: string; measure: Measure }) {
  const speed = measure === 'speed';
  /** The fly axis; the 0–10 axis is always seconds */
  const flyValue = (seconds: number) => (speed ? mph(seconds) : seconds);
  const [team, setTeam] = useState('all');
  const [runIn, setRunIn] = useState(20);
  const [sex, setSex] = useState('all');
  const [band, setBand] = useState('all');
  const teams = useTeamOptions(organizationId);
  const { data, isLoading, isError, error } = useScatter(organizationId, team === 'all' ? undefined : team, runIn);

  const points = (data?.points ?? []).filter(p =>
    (sex === 'all' || p.gender === sex) &&
    (band === 'all' || (p.age >= AGE_BANDS[band][0] && p.age <= AGE_BANDS[band][1])));
  const grouped = sex !== 'all' && band !== 'all';
  const medians = grouped && points.length >= MEDIAN_MIN_ATHLETES
    ? { ten: median(points.map(p => p.ten)), fly: median(points.map(p => p.fly)) }
    : null;
  const line = { type: 'line' as const, borderColor: '#6b7280', borderDash: [6, 5], borderWidth: 1 };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-4">
        <Choice label="Team" value={team} onChange={setTeam} options={teams} />
        <Choice label="Fly run-in" value={String(runIn)} onChange={v => setRunIn(Number(v))} options={[['20', '20 yd'], ['30', '30 yd']]} />
        <Choice label="Sex" value={sex} onChange={setSex} options={[['all', 'All'], ['Female', 'Female'], ['Male', 'Male']]} />
        <Choice label="Age at test" value={band} onChange={setBand}
          options={[['all', 'All ages'], ...Object.keys(AGE_BANDS).map(b => [b, b] as [string, string])]} />
      </div>
      {isError ? (
        <p role="alert" className="text-sm text-red-700">{`Could not load runs. ${error?.message ?? ''}`}</p>
      ) : isLoading ? (
        <p role="status" className="text-sm text-muted-foreground">Loading...</p>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            {'Yards only: a 10 m fly has no known run-in. Fastest 0–10 and fly tested within 30 days, last 12 months. '}
            {'Start stance, distance behind the first gate and growth stage are not recorded. '}
            {'Some dash-derived flies imported before December 2026 may appear as real flies. '}
            {medians
              ? `Dashed lines are the median of this group (0–10 ${medians.ten.toFixed(2)} s, fly ${speed ? `${mph(medians.fly).toFixed(1)} mph` : `${medians.fly.toFixed(2)} s`}), not a standard.`
              : `Pick one sex and one age band with ${MEDIAN_MIN_ATHLETES} or more athletes to see group medians.`}
          </p>
          {points.length === 0 ? (
            <p role="status" className="text-sm text-muted-foreground">No athlete has both tests for this choice.</p>
          ) : (
            <>
              <div className="h-96" aria-hidden>
                <Scatter
                  plugins={[initialsPlugin]}
                  data={{ datasets: [{ data: points.map(p => ({ x: p.ten, y: flyValue(p.fly), name: p.name })), backgroundColor: '#1d4ed8', pointRadius: 11, pointHoverRadius: 12 }] }}
                  options={{
                    animation: false,
                    responsive: true,
                    maintainAspectRatio: false,
                    plugins: {
                      legend: { display: false },
                      zoom: { zoom: { wheel: { enabled: false }, pinch: { enabled: false } } },
                      tooltip: { callbacks: { label: c => `${(c.raw as { name: string }).name}: ${Number(c.parsed.x).toFixed(2)} s, ${speed ? `${Number(c.parsed.y).toFixed(1)} mph` : `fly ${Number(c.parsed.y).toFixed(2)} s`}` } },
                      annotation: { annotations: medians ? {
                        ten: { ...line, xMin: medians.ten, xMax: medians.ten },
                        fly: { ...line, yMin: flyValue(medians.fly), yMax: flyValue(medians.fly) },
                      } : {} },
                    },
                    // Reversed: a faster 0–10 is further right
                    scales: {
                      x: { type: 'linear', reverse: true, grace: '5%', title: { display: true, text: '0–10 yd time, s (faster →)' } },
                      y: { reverse: !speed, grace: '5%', title: { display: true, text: speed ? 'Top speed, mph' : '10 yd fly time, s (faster ↑)' } },
                    },
                  }}
                />
              </div>
              <Table aria-label="Acceleration and top speed by athlete" scrollLabel="Acceleration and top speed by athlete">
                <TableHeader>
                  <TableRow>
                    <TableHead scope="col" className="sticky left-0 z-10 bg-background">Athlete</TableHead>
                    <TableHead scope="col" className="text-right">0–10 (s)</TableHead>
                    <TableHead scope="col" className="text-right">Fly 10 (s)</TableHead>
                    <TableHead scope="col" className="text-right">Top mph</TableHead>
                    <TableHead scope="col">Tested</TableHead>
                    {medians && <TableHead scope="col">Against the group</TableHead>}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {[...points].sort((a, b) => a.name.localeCompare(b.name)).map(p => (
                    <TableRow key={p.id}>
                      <TableHead scope="row" className="sticky left-0 z-10 whitespace-nowrap bg-background font-medium text-foreground">
                        {p.name}
                        {p.typed && <div className="text-xs font-normal text-muted-foreground">includes typed in</div>}
                      </TableHead>
                      <TableCell className="text-right tabular-nums">{p.ten.toFixed(2)}</TableCell>
                      <TableCell className="text-right tabular-nums">{p.fly.toFixed(2)}</TableCell>
                      <TableCell className="text-right tabular-nums">{mph(p.fly).toFixed(1)}</TableCell>
                      <TableCell className="whitespace-nowrap">
                        {p.tenDate === p.flyDate ? shortDate(p.tenDate) : `${shortDate(p.tenDate)} and ${shortDate(p.flyDate)}`}
                      </TableCell>
                      {medians && <TableCell>{quadrant(p.ten, p.fly, medians.ten, medians.fly) ?? 'Too close to the median to call'}</TableCell>}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </>
          )}
          {!!data?.missing.length && (
            <p className="text-sm">{`Not shown (whole team or organization, any sex and age): ${data.missing.map(m => `${m.name} (${m.reason})`).join(', ')}.`}</p>
          )}
        </>
      )}
    </div>
  );
}
