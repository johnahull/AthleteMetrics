import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import Publish from '../publish';

const auth = vi.hoisted(() => ({
  isSiteAdmin: true,
  organizationContext: 'org-1' as string | null,
  userOrganizations: [] as { organizationId: string; role: string }[],
}));
vi.mock('@/lib/auth', () => ({
  useAuth: () => ({
    user: { id: 'u', username: 'u', isSiteAdmin: auth.isSiteAdmin },
    organizationContext: auth.organizationContext,
    userOrganizations: auth.userOrganizations,
    isAuthenticated: true,
  }),
}));

const pdfText = vi.fn();
const pdfSave = vi.fn();
const autoTable = vi.fn();
vi.mock('jspdf', () => ({
  default: vi.fn().mockImplementation(function () {
    return {
      internal: { pageSize: { getWidth: () => 297, getHeight: () => 210 } },
      setFontSize: vi.fn(),
      splitTextToSize: (t: string) => [t],
      text: pdfText,
      addPage: vi.fn(),
      save: pdfSave,
    };
  }),
}));
vi.mock('jspdf-autotable', () => ({ autoTable: (...args: unknown[]) => autoTable(...args) }));

vi.mock('@/hooks/use-available-metrics', () => ({
  useAvailableMetrics: () => ({
    metrics: [
      { code: 'JUMP_BROAD', label: 'Broad Jump', unit: 'in', category: 'Power', metricType: 'higher_is_better' },
      { code: 'DASH_30YD', label: '30-Yard Dash', unit: 's', category: 'Speed', metricType: 'lower_is_better' },
      { code: 'DASH_5YD', label: '5-Yard Split', unit: 's', category: 'Speed', metricType: 'lower_is_better' },
    ],
    isLoading: false,
  }),
}));

const row = (id: string, name: string, metric: string, value: string) => ({
  id: `${id}-${metric}-${value}`,
  metric,
  value,
  units: metric === 'JUMP_BROAD' ? 'in' : 's',
  date: '2026-12-28',
  user: { id, fullName: name, birthYear: 2010, sports: [], teams: [] },
});

const rows = [
  row('a', 'Alice', 'DASH_30YD', '4.500'),
  row('a', 'Alice', 'DASH_30YD', '4.400'),
  row('a', 'Alice', 'DASH_5YD', '1.200'),
  row('a', 'Alice', 'JUMP_BROAD', '80.000'),
  row('a', 'Alice', 'JUMP_BROAD', '84.000'),
  row('b', 'Bob', 'DASH_30YD', '4.200'),
  row('b', 'Bob', 'DASH_5YD', '1.100'),
  // not selected: must not show
  row('c', 'Cara', 'FLY10_TIME', '1.30'),
];

let data: any[] = rows;
let failing = '';
let requests: URLSearchParams[] = [];
let teamRequests: URLSearchParams[] = [];

function renderPage() {
  global.fetch = vi.fn().mockImplementation(async (url: string) => {
    const { pathname, searchParams } = new URL(url, 'http://x');
    if (pathname === '/api/teams') {
      teamRequests.push(searchParams);
      if (failing === 'teams') return { ok: false, json: async () => ({}) };
      return { ok: true, json: async () => [{ id: 't1', name: 'Varsity' }] };
    }
    if (pathname !== '/api/measurements') return { ok: true, json: async () => [] };
    requests.push(searchParams);
    const metric = searchParams.get('metric');
    if (metric === failing) return { ok: false, json: async () => ({ message: 'Too many measurement requests' }) };
    return { ok: true, json: async () => data.filter((r) => r.metric === metric) };
  }) as any;
  render(
    <QueryClientProvider
      client={new QueryClient({
        defaultOptions: {
          queries: {
            retry: false,
            queryFn: async ({ queryKey }) => {
              const response = await fetch(String(queryKey[0]));
              if (!response.ok) throw new Error('Request failed');
              return response.json();
            },
          },
        },
      })}
    >
      <Publish />
    </QueryClientProvider>,
  );
}

async function pick(testId: string, option: string) {
  fireEvent.click(screen.getByTestId(testId));
  fireEvent.click(await screen.findByRole('option', { name: option }));
}

const bodyRows = () =>
  within(screen.getByTestId('metric-grid'))
    .getAllByRole('row')
    .slice(1)
    .map((r) => within(r).getAllByRole('cell').map((c) => c.textContent));

const setInput = (testId: string, value: string) =>
  fireEvent.change(screen.getByTestId(testId), { target: { value } });

async function sessionGrid() {
  renderPage();
  await pick('select-metric', '30-Yard Dash');
  await pick('select-add-metric', 'Broad Jump');
  await waitFor(() => expect(bodyRows()).toHaveLength(2));
}

describe('Publish page multi-metric grid', () => {
  beforeEach(() => {
    data = rows;
    failing = '';
    requests = [];
    teamRequests = [];
    auth.isSiteAdmin = true;
    auth.organizationContext = 'org-1';
    auth.userOrganizations = [];
    autoTable.mockClear();
    pdfText.mockClear();
    pdfSave.mockClear();
  });
  const zone = process.env.TZ;
  afterEach(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });

  it('shows one row per athlete with the best value in each metric column', async () => {
    renderPage();
    await pick('select-metric', '30-Yard Dash');
    await pick('select-add-metric', 'Broad Jump');
    await pick('select-add-metric', '5-Yard Split');

    await waitFor(() => expect(screen.getByTestId('metric-grid')).toBeInTheDocument());
    const headers = within(screen.getByTestId('metric-grid'))
      .getAllByRole('columnheader')
      .map((h) => h.textContent);
    // Speed before power, splits by distance, whatever order they were picked in
    expect(headers).toEqual(['Athlete', 'Teams', '5-Yard Split', '30-Yard Dash', 'Broad Jump']);

    await waitFor(() => expect(bodyRows()).toHaveLength(2));
    expect(bodyRows()[0]).toEqual(['AliceBirth Year: 2010', 'Independent Athlete', '1.20 s', '4.40 s', '84.0 in']);
    expect(bodyRows()[1]).toEqual(['BobBirth Year: 2010', 'Independent Athlete', '1.10 s', '4.20 s', '—']);
  });

  it('sorts by a metric column best first, blanks last in both directions', async () => {
    renderPage();
    await pick('select-metric', '30-Yard Dash');
    await pick('select-add-metric', 'Broad Jump');
    await waitFor(() => expect(bodyRows()).toHaveLength(2));

    const names = () => bodyRows().map((r) => r[0]!.replace(/Birth.*/, ''));

    fireEvent.click(screen.getByRole('button', { name: '30-Yard Dash' }));
    expect(names()).toEqual(['Bob', 'Alice']);

    fireEvent.click(screen.getByRole('button', { name: 'Broad Jump' }));
    expect(names()).toEqual(['Alice', 'Bob']);
    fireEvent.click(screen.getByRole('button', { name: 'Broad Jump' }));
    expect(names()).toEqual(['Alice', 'Bob']);
  });

  it('returns to the single-metric list when the added metric is removed', async () => {
    renderPage();
    await pick('select-metric', '30-Yard Dash');
    await pick('select-add-metric', 'Broad Jump');
    fireEvent.click(screen.getByRole('button', { name: 'Remove Broad Jump' }));

    expect(screen.queryByTestId('metric-grid')).not.toBeInTheDocument();
    expect(await screen.findByTestId('sort-header-value')).toBeInTheDocument();
  });

  it('asks for one metric per request, in the selected organization, with calendar dates', async () => {
    process.env.TZ = 'America/New_York';
    await sessionGrid();
    setInput('input-date-from', '2026-12-28');
    setInput('input-date-to', '2026-12-28');

    await waitFor(() => expect(requests.filter((r) => r.get('dateTo')).length).toBeGreaterThanOrEqual(2));
    const last = requests.slice(-2);
    expect(last.map((r) => r.get('metric')).sort()).toEqual(['DASH_30YD', 'JUMP_BROAD']);
    for (const r of last) {
      expect(r.get('organizationId')).toBe('org-1');
      expect(r.get('dateFrom')).toBe('2026-12-28');
      expect(r.get('dateTo')).toBe('2026-12-28');
    }
  });

  it('asks the coached organization in every request for a user who is an athlete elsewhere', async () => {
    auth.isSiteAdmin = false;
    auth.organizationContext = null;
    auth.userOrganizations = [{ organizationId: 'a', role: 'athlete' }, { organizationId: 'b', role: 'coach' }];
    await sessionGrid();
    expect(requests.map((r) => r.get('metric'))).toEqual(expect.arrayContaining(['DASH_30YD', 'JUMP_BROAD']));
    expect(requests.every((r) => r.get('organizationId') === 'b')).toBe(true);
    expect(teamRequests.every((r) => r.get('organizationId') === 'b')).toBe(true);
  });

  it('does not send a request for an incomplete birth year', async () => {
    await sessionGrid();
    const before = requests.length;
    setInput('input-birth-year-from', '2');
    setInput('input-birth-year-from', '20');
    setInput('input-birth-year-from', '201');
    expect(requests).toHaveLength(before);
  });

  it('asks the server for the selected team in every metric request', async () => {
    await sessionGrid();
    await pick('select-team', 'Varsity');

    await waitFor(() => expect(requests.filter((r) => r.get('teamIds') === 't1')).toHaveLength(2));
  });

  it('shows an error instead of a partial grid, and disables the PDF', async () => {
    failing = 'JUMP_BROAD';
    renderPage();
    await pick('select-metric', '30-Yard Dash');
    await pick('select-add-metric', 'Broad Jump');

    expect(await screen.findByText('Too many measurement requests')).toBeInTheDocument();
    expect(screen.queryByTestId('metric-grid')).not.toBeInTheDocument();
    expect(screen.getByTestId('export-pdf-button')).toBeDisabled();
  });

  it('shows no results when a metric reaches the server row limit', async () => {
    data = Array.from({ length: 1000 }, (_, i) => ({ ...row('a', 'Alice', 'DASH_30YD', '4.500'), id: `m${i}` }));
    renderPage();
    await pick('select-metric', '30-Yard Dash');

    expect(await screen.findByText(/Too many results/)).toBeInTheDocument();
    expect(screen.getByTestId('export-pdf-button')).toBeDisabled();
  });

  it('exports the grid as on screen, with every filter and the sort', async () => {
    await sessionGrid();
    await pick('select-gender', 'Female');
    await waitFor(() => expect(bodyRows()).toHaveLength(2));
    fireEvent.click(screen.getByRole('button', { name: '30-Yard Dash' }));
    fireEvent.click(screen.getByTestId('export-pdf-button'));

    const table = autoTable.mock.calls[0][1] as { head: string[][]; body: string[][] };
    expect(table.head).toEqual([['Athlete', 'Teams', '30-Yard Dash', 'Broad Jump']]);
    expect(table.body).toEqual([
      ['Bob', 'Independent Athlete', '4.20 s', '—'],
      ['Alice', 'Independent Athlete', '4.40 s', '84.0 in'],
    ]);
    const printed = pdfText.mock.calls.map((c) => String(c[0])).join('\n');
    expect(printed).toContain('All dates');
    expect(printed).toContain('Gender: Female');
    expect(printed).toContain('Sorted by 30-Yard Dash');
    expect(printed).toContain('do not add or subtract');
    expect(pdfSave).toHaveBeenCalled();
  });

  it('loads the teams of the selected organization', async () => {
    renderPage();
    await waitFor(() => expect(teamRequests[0]?.get('organizationId')).toBe('org-1'));
  });

  it('says so when the teams cannot be loaded', async () => {
    failing = 'teams';
    renderPage();
    expect(await screen.findByText('Could not load teams')).toBeInTheDocument();
  });

  // The server refuses a team list without an organization for a site admin
  it('reports no team error when a site admin has no organization selected', async () => {
    auth.organizationContext = null;
    failing = 'teams';
    renderPage();
    await pick('select-metric', '30-Yard Dash');
    await waitFor(() => expect(requests).toHaveLength(1));
    await waitFor(() => expect(teamRequests).toHaveLength(1));
    expect(screen.queryByText('Could not load teams')).not.toBeInTheDocument();
  });

  it('shows a third decimal when the value has one, and always under a second', async () => {
    data = [{ ...row('a', 'Alice', 'DASH_30YD', '0.178') }, row('a', 'Alice', 'JUMP_BROAD', '84.125'), row('b', 'Bob', 'DASH_30YD', '0.180'), row('b', 'Bob', 'JUMP_BROAD', '84.000')];
    renderPage();
    await pick('select-metric', '30-Yard Dash');
    await pick('select-add-metric', 'Broad Jump');
    await waitFor(() => expect(bodyRows()[0]).toContain('0.178 s'));
    expect(bodyRows()[0]).toContain('84.125 in');
    expect(bodyRows()[1]).toContain('0.180 s');
    expect(bodyRows()[1]).toContain('84.0 in');
  });

  it('drops the row selection when a filter changes', async () => {
    renderPage();
    await pick('select-metric', '30-Yard Dash');
    fireEvent.click((await screen.findAllByRole('checkbox', { name: /Select measurement for/ }))[0]);
    expect(screen.getByText('1 measurement selected')).toBeInTheDocument();

    setInput('input-date-from', '2026-12-28');
    expect(screen.queryByText(/measurement selected/)).not.toBeInTheDocument();
  });

  it('names the sort direction, and announces the order of the values', async () => {
    await sessionGrid();
    fireEvent.click(screen.getByRole('button', { name: 'Broad Jump' }));
    // Best first on a jump runs from high to low
    expect(screen.getByRole('button', { name: 'Broad Jump' }).closest('th')).toHaveAttribute('aria-sort', 'descending');

    fireEvent.click(screen.getByTestId('export-pdf-button'));
    expect(pdfText.mock.calls.map((c) => String(c[0]))).toContain('Sorted by Broad Jump, best first');
  });

  it('does not print a filter that was not applied', async () => {
    await sessionGrid();
    setInput('input-birth-year-from', '201');
    fireEvent.click(screen.getByTestId('export-pdf-button'));
    expect(pdfText.mock.calls.map((c) => String(c[0])).join()).not.toContain('Birth Years');
  });
});
