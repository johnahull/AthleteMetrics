/** Compare runs across athletes (AM-FEAT-040). Coaches and org admins only; the server enforces it per organization. */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { HeadToHead, type HeadToHeadView } from '@/components/compare-runs/HeadToHead';
import { FlyBoard } from '@/components/compare-runs/FlyBoard';
import { ScatterView } from '@/components/compare-runs/ScatterView';
import { Choice } from '@/components/compare-runs/Choice';
import type { Picked } from '@/components/compare-runs/AthletePicker';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { useAuth } from '@/lib/auth';
import type { Measure } from '@/utils/run-comparison';
import { request } from '@/lib/request';

const SELECTED = 'data-[state=on]:bg-foreground data-[state=on]:text-background';
const VIEWS: [string, string][] = [
  ['splits', 'Split table'],
  ['fly', 'Fly session board'],
  ['speed', 'Speed by segment'],
  ['gap', 'Gap chart'],
  ['scatter', 'Accel vs top speed'],
  ['race', 'Ghost race'],
];

export default function CompareRunsPage() {
  const { user, userOrganizations, organizationContext, isLoading, organizationsLoading } = useAuth();
  const [chosen, setChosen] = useState<string>();
  const [view, setView] = useState('splits');
  // Seconds or mph: each view keeps its own default until the coach picks, then the pick holds on every tab
  const [chosenMeasure, setMeasure] = useState<Measure>();
  // Picks belong to one organization
  const [picks, setPicks] = useState<Record<string, Picked[]>>({});

  const siteAdmin = !!user?.isSiteAdmin;
  const { data: everyOrg, isLoading: everyOrgLoading, isError: everyOrgFailed } = useQuery({
    queryKey: ['/api/organizations'],
    queryFn: () => request<Array<{ id: string; name: string }>>('/api/organizations'),
    enabled: siteAdmin,
  });
  const orgs = siteAdmin
    ? everyOrg ?? []
    : (userOrganizations ?? [])
      .filter(o => o.role === 'coach' || o.role === 'org_admin')
      .map(o => ({ id: o.organizationId, name: o.organizationName }));
  const organizationId = orgs.find(o => o.id === chosen)?.id ?? orgs.find(o => o.id === organizationContext)?.id ?? orgs[0]?.id;

  if (isLoading || organizationsLoading || everyOrgLoading) return <p role="status" className="p-6 text-sm text-muted-foreground">Loading...</p>;
  if (everyOrgFailed) return <p role="alert" className="p-6 text-sm text-red-700">Could not load organizations.</p>;
  if (!organizationId) return <p className="p-6 text-sm text-muted-foreground">Compare runs is for coaches and organization admins.</p>;

  const measure = chosenMeasure ?? (view === 'speed' || view === 'scatter' ? 'speed' : 'time');
  const picked = picks[organizationId] ?? [];
  const onPick = (next: Picked[]) => setPicks(p => ({ ...p, [organizationId]: next }));

  return (
    <div className="mx-auto max-w-6xl space-y-4 px-4 py-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold tracking-tight">Compare runs</h1>
        {orgs.length > 1 && (
          <Choice label="Organization" value={organizationId} onChange={setChosen} options={orgs.map(o => [o.id, o.name])} />
        )}
      </div>
      <Tabs value={view} onValueChange={setView}>
        <TabsList className="h-auto flex-wrap justify-start">
          {VIEWS.map(([value, label]) => <TabsTrigger key={value} value={value}>{label}</TabsTrigger>)}
        </TabsList>
        <TabsContent value={view} forceMount>
          {view !== 'gap' && view !== 'race' && (
            <ToggleGroup type="single" size="sm" variant="outline" aria-label="Show results in" className="mb-3 justify-start"
              value={measure} onValueChange={v => v && setMeasure(v as Measure)}>
              {/* A solid fill: the default selected colours are 3.5:1 */}
              <ToggleGroupItem value="time" className={SELECTED}>Seconds</ToggleGroupItem>
              <ToggleGroupItem value="speed" className={SELECTED}>mph</ToggleGroupItem>
            </ToggleGroup>
          )}
          {view === 'fly' && <FlyBoard key={organizationId} measure={measure} organizationId={organizationId} />}
          {view === 'scatter' && <ScatterView key={organizationId} measure={measure} organizationId={organizationId} />}
          {/* Stays mounted behind the team tabs, so chosen runs and filters survive a visit there */}
          <div hidden={view === 'fly' || view === 'scatter'}>
            <HeadToHead key={organizationId} measure={measure} organizationId={organizationId} view={view as HeadToHeadView} picked={picked} onPick={onPick} />
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}
