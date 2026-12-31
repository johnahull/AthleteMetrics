import { Line } from 'react-chartjs-2';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { SERIES, Swatch } from './series';
import type { Entry } from './SplitTable';

/** One line per athlete, with the same numbers in a table: a chart canvas cannot be read by a screen reader */
export function RunLines({ label, columns, entries, values, format, axis, reverse = false, tooClose }: {
  label: string;
  columns: string[];
  entries: Entry[];
  values: (entry: Entry) => (number | undefined)[];
  format: (value: number) => string;
  axis: string;
  /** Lower values at the top, for times */
  reverse?: boolean;
  /** Table cells for which this is true get ≈, spoken as words; the axis ticks do not */
  tooClose?: (value: number) => boolean;
}) {
  const rows = entries.map(entry => ({ entry, values: values(entry) }));
  return (
    <div className="space-y-3">
      <div className="h-80" aria-hidden>
        <Line
          data={{
            labels: columns,
            datasets: rows.map(({ entry, values: v }) => ({
              label: entry.name,
              data: v.map(x => x ?? null),
              borderColor: SERIES[entry.index].color,
              backgroundColor: SERIES[entry.index].color,
              borderDash: SERIES[entry.index].dash,
              borderWidth: 3,
              pointRadius: 4,
            })),
          }}
          options={{
            animation: false,
            responsive: true,
            maintainAspectRatio: false,
            plugins: { legend: { position: 'bottom' }, zoom: { zoom: { wheel: { enabled: false }, pinch: { enabled: false } } } },
            scales: { y: { reverse, title: { display: true, text: axis }, ticks: { callback: v => format(Number(v)) } } },
          }}
        />
      </div>
      <Table aria-label={label} scrollLabel={label}>
        <TableHeader>
          <TableRow>
            <TableHead scope="col" className="sticky left-0 z-10 bg-background">Athlete</TableHead>
            {columns.map(c => <TableHead key={c} scope="col" className="text-right">{c}</TableHead>)}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map(({ entry, values: v }) => (
            <TableRow key={entry.id}>
              <TableHead scope="row" className="sticky left-0 z-10 whitespace-nowrap bg-background font-medium text-foreground">
                <Swatch index={entry.index} />{entry.name}
              </TableHead>
              {v.map((x, i) => (
                <TableCell key={columns[i]} className="whitespace-nowrap text-right tabular-nums">{x === undefined ? <><span aria-hidden>—</span><span className="sr-only">no time</span></> : (
                  <>
                    {format(x)}
                    {tooClose?.(x) && <><span aria-hidden> ≈</span><span className="sr-only">, too close to call</span></>}
                  </>
                )}</TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
