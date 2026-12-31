/** Compare runs across athletes (AM-FEAT-040). Coaches and org admins only; the server enforces it per organization. */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { HeadToHead } from '@/components/compare-runs/HeadToHead';
import { FlyBoard } from '@/components/compare-runs/FlyBoard';
import { Choice } from '@/components/compare-runs/Choice';
import type { Picked } from '@/components/compare-runs/AthletePicker';
import { useAuth } from '@/lib/auth';
import { request } from '@/lib/request';

export default function CompareRunsPage() {
  const { user, userOrganizations, organizationContext, isLoading, organizationsLoading } = useAuth();
  const [chosen, setChosen] = useState<string>();
  const [view, setView] = useState('splits');
  // Picks belong to one organization
  const [picks, setPicks] = useState<Record<string, Picked[]>>({});

  const siteAdmin = !!user?.isSiteAdmin;
  const { data: everyOrg } = useQuery({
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

  if (isLoading || organizationsLoading) return <p className="p-6 text-sm text-muted-foreground">Loading...</p>;
  if (!organizationId) return <p className="p-6 text-sm text-muted-foreground">Compare runs is for coaches and organization admins.</p>;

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
          <TabsTrigger value="splits">Split table</TabsTrigger>
          <TabsTrigger value="fly">Fly session board</TabsTrigger>
        </TabsList>
        <TabsContent value="splits">
          <HeadToHead key={organizationId} organizationId={organizationId} view="splits" picked={picked} onPick={onPick} />
        </TabsContent>
        <TabsContent value="fly">
          <FlyBoard key={organizationId} organizationId={organizationId} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
