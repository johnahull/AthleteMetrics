import { useEffect, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { format } from 'date-fns';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { teamIsOptional } from '@/hooks/use-measurement-form';
import { useAuth } from '@/lib/auth';
import { AthleteSelector } from '@/components/ui/athlete-selector';
import { useToast } from '@/hooks/use-toast';
import { apiRequest } from '@/lib/queryClient';
import { useEventRegistrations } from '@/lib/events-api';
import { EVENT_DATA_ENTRY_REGISTRATION_STATUSES } from '@shared/schema';
import { gateDistances, runEntrySchema, splitMetricCode, RUN_DRILL_CODES, RUN_DRILL_LABELS } from '@shared/run-entry';
import { checkOutlier } from '@shared/outlier-ranges';
import { useEntryOrganization, athletesKey } from "@/hooks/use-entry-organization";
import { EntryOrganizationSelect } from "@/components/EntryOrganizationSelect";

export interface RunEntryFormProps {
  /** Save to this event; athletes are the event's registrations */
  eventId?: string;
  /** Fixed athlete (profile page, athlete self-entry); otherwise the form asks */
  athleteId?: string;
  /** 'YYYY-MM-DD'; today when omitted */
  defaultDate?: string;
  /** The athlete is entering their own run, which a coach has to verify */
  selfEntry?: boolean;
  /** Called after a run is saved */
  onSaved?: () => void;
  /** false where the page already has the organization picker */
  showOrganization?: boolean;
  /** Shows a Cancel button */
  onCancel?: () => void;
}

interface FormValues {
  athleteId: string;
  date: string;
  drillMetric: string;
  finalTime: string;
  splits: Record<string, string>;
  teamId: string;
}

/** The run form: one sprint (dash with gate splits, or a 10 yd / 10 m fly) typed in by hand. Used inline and in the dialog. */
export function RunEntryForm({
  eventId, athleteId, defaultDate, selfEntry, onSaved, onCancel, showOrganization = true,
}: RunEntryFormProps) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const { organizationId, required } = useEntryOrganization(athleteId);
  // Kept across retries so the server can refuse a second copy; replaced once the run is saved
  const [runId, setRunId] = useState(() => crypto.randomUUID());
  const [error, setError] = useState<string | null>(null);
  const { register, handleSubmit, setValue, watch, reset, getValues, setFocus } = useForm<FormValues>({
    defaultValues: {
      athleteId: athleteId ?? '',
      date: defaultDate ?? format(new Date(), 'yyyy-MM-dd'),
      drillMetric: 'DASH_40YD',
      finalTime: '',
      splits: {},
      teamId: '',
    },
  });
  const values = watch();
  const gates = gateDistances(values.drillMetric);

  const { data: registrations } = useEventRegistrations(athleteId ? undefined : eventId);
  // An event run belongs to the event's organization; your own run stays personal
  const needsOrganization = required && !eventId && !selfEntry && athleteId !== user?.id;
  const { data: allAthletes } = useQuery<any[]>({
    queryKey: athletesKey(organizationId),
    enabled: !athleteId && !eventId && (!needsOrganization || !!organizationId),
  });
  const eligible: readonly string[] = EVENT_DATA_ENTRY_REGISTRATION_STATUSES;
  const athletes = eventId
    ? (registrations ?? [])
        .filter((r) => eligible.includes(r.status))
        .map((r) => ({ id: r.userId, fullName: r.userFullNameSnapshot }))
    : (allAthletes ?? []).map((a) => ({ ...a, fullName: a.fullName || 'Unknown' }));

  // Another organization has other athletes and teams
  const previousOrganization = useRef(organizationId);
  useEffect(() => {
    if (previousOrganization.current && previousOrganization.current !== organizationId) {
      if (!athleteId) setValue('athleteId', '');
      setValue('teamId', '');
    }
    previousOrganization.current = organizationId;
  }, [organizationId]);

  // Only asked when the athlete is on several teams: the server does not pick one
  const { data: activeTeams } = useQuery<Array<{ teamId: string; teamName: string; organizationId: string }>>({
    queryKey: [`/api/athletes/${values.athleteId}/active-teams?date=${values.date}`],
    enabled: !eventId && !!values.athleteId && !!values.date,
  });
  const teams = (activeTeams ?? []).filter((t) => !needsOrganization || !organizationId || t.organizationId === organizationId);
  const needsTeam = !eventId && teams.length > 1;

  const save = useMutation({
    mutationFn: async (body: object) => {
      const url = eventId ? `/api/events/${eventId}/runs` : '/api/measurements/runs';
      return (await apiRequest('POST', url, body)).json();
    },
    onSuccess: () => saved(),
    // 409: on both run routes the only 409 is DuplicateRunError, so an earlier try of this same run got through and
    // only its answer was lost. Do not treat other 409s as a save if a route ever returns one.
    onError: (e: Error) => (e.message.startsWith('409') ? saved() : setError(serverMessage(e))),
  });

  function saved() {
    // Analytics query keys are full paths ('/api/analytics/dashboard'), so match by prefix
    queryClient.invalidateQueries({
      predicate: (q) => /^\/api\/(measurements|analytics|athletes)/.test(String(q.queryKey[0])),
    });
    if (eventId) queryClient.invalidateQueries({ queryKey: ['events', eventId] });
    toast({
      title: 'Run saved',
      description: selfEntry ? 'A coach needs to verify it before it counts.' : undefined,
    });
    // A new run next time: same athlete, date, type and team, no times. Every gate is named: reset with splits: {}
    // leaves the old numbers in the registered split inputs
    setRunId(crypto.randomUUID());
    const kept = getValues();
    reset({ ...kept, finalTime: '', splits: Object.fromEntries(gateDistances(kept.drillMetric).map((d) => [d, ''])) });
    // After the re-render: the Save button was just disabled and then enabled, and would keep focus otherwise
    setTimeout(() => setFocus('finalTime'), 0);
    onSaved?.();
  }

  const splitEntries = gates
    .map((distance) => ({ distance, text: (values.splits?.[distance] ?? '').trim() }))
    .filter((s) => s.text !== '');

  const warnings = [
    { metric: values.drillMetric, value: Number(values.finalTime) },
    ...splitEntries.map((s) => ({ metric: splitMetricCode(values.drillMetric, s.distance), value: Number(s.text) })),
  ].flatMap(({ metric, value }) => (value > 0 ? checkOutlier(metric, value) ?? [] : []));

  const submit = handleSubmit(() => {
    setError(null);
    const parsed = runEntrySchema.safeParse({
      runId,
      athleteId: values.athleteId,
      date: values.date,
      drillMetric: values.drillMetric,
      finalTime: Number(values.finalTime),
      splits: splitEntries.map((s) => ({ distance: s.distance, time: Number(s.text) })),
      teamId: needsTeam && values.teamId ? values.teamId : undefined,
    });
    if (!parsed.success) return setError(parsed.error.issues[0].message);
    save.mutate({ ...parsed.data, organizationId });
  });

  return (
    <form onSubmit={submit} noValidate className="space-y-4">
      {showOrganization && needsOrganization && <EntryOrganizationSelect athleteId={athleteId} />}
      {!athleteId && (
        <div className="space-y-1">
          <Label>Athlete</Label>
          <AthleteSelector
            athletes={athletes}
            selectedAthlete={athletes.find((a) => a.id === values.athleteId) ?? null}
            onSelect={(a) => setValue('athleteId', a?.id ?? '')}
            data-testid="run-athlete"
          />
        </div>
      )}

      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1">
          <Label htmlFor="run-type">Run type</Label>
          <Select
            value={values.drillMetric}
            onValueChange={(v) => {
              setValue('drillMetric', v);
              setValue('splits', {});
            }}
          >
            <SelectTrigger id="run-type"><SelectValue /></SelectTrigger>
            <SelectContent>
              {RUN_DRILL_CODES.map((code) => (
                <SelectItem key={code} value={code}>{RUN_DRILL_LABELS[code]}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="run-date">Date</Label>
          <Input id="run-date" type="date" {...register('date')} />
        </div>
      </div>

      {needsTeam && (
        <div className="space-y-1">
          <Label htmlFor="run-team">{teamIsOptional(teams, !!selfEntry || values.athleteId === user?.id) ? 'Team (optional)' : 'Team'}</Label>
          <Select value={values.teamId} onValueChange={(v) => setValue('teamId', v)}>
            <SelectTrigger id="run-team"><SelectValue placeholder="Choose a team" /></SelectTrigger>
            <SelectContent>
              {teams.map((t) => (
                <SelectItem key={t.teamId} value={t.teamId}>{t.teamName}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}

      <div className="space-y-1">
        <Label htmlFor="run-final">Final time (s)</Label>
        <Input id="run-final" type="number" step="0.001" min="0" inputMode="decimal" {...register('finalTime')} />
      </div>

      {gates.length > 0 && (
        <fieldset className="space-y-1">
          <legend className="text-sm font-medium">Gate splits (s, optional)</legend>
          <div className="grid grid-cols-2 gap-3">
            {gates.map((distance) => (
              <div key={`${values.drillMetric}-${distance}`} className="space-y-1">
                <Label htmlFor={`run-split-${distance}`}>
                  {distance} {values.drillMetric.endsWith('YD') ? 'yd' : 'm'}
                </Label>
                <Input
                  id={`run-split-${distance}`}
                  type="number"
                  step="0.001"
                  min="0"
                  inputMode="decimal"
                  {...register(`splits.${distance}`)}
                />
              </div>
            ))}
          </div>
        </fieldset>
      )}

      {warnings.length > 0 && (
        <ul className="text-sm text-amber-700" aria-live="polite">
          {warnings.map((w) => <li key={w}>Check: {w}</li>)}
        </ul>
      )}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        {onCancel && <Button type="button" variant="outline" onClick={onCancel}>Cancel</Button>}
        <Button type="submit" disabled={save.isPending || (needsOrganization && !organizationId)}>{save.isPending ? 'Saving…' : 'Save run'}</Button>
      </div>
    </form>
  );
}

/** apiRequest throws "<status>: <body>"; show the body's message */
function serverMessage(e: Error): string {
  try {
    const body = JSON.parse(e.message.replace(/^\d+:\s*/, ''));
    return body.message || body.error || e.message;
  } catch {
    return e.message;
  }
}
