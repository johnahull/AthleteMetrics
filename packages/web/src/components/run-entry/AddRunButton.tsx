/**
 * "Add Run" button and dialog: type in one sprint (dash with gate splits, or a 10 yd / 10 m fly) by hand.
 * With eventId the run is saved to the event; otherwise it is a plain (or, for an athlete, personal) measurement.
 */

import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { format } from 'date-fns';
import { Timer } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { AthleteSelector } from '@/components/ui/athlete-selector';
import { useToast } from '@/hooks/use-toast';
import { apiRequest } from '@/lib/queryClient';
import { useEventRegistrations } from '@/lib/events-api';
import { EVENT_DATA_ENTRY_REGISTRATION_STATUSES } from '@shared/schema';
import { gateDistances, runEntrySchema, splitMetricCode, RUN_DRILL_CODES, RUN_DRILL_LABELS } from '@shared/run-entry';
import { checkOutlier } from '@shared/outlier-ranges';

interface AddRunProps {
  /** Save to this event; athletes are the event's registrations */
  eventId?: string;
  /** Fixed athlete (profile page, athlete self-entry); otherwise the dialog asks */
  athleteId?: string;
  /** 'YYYY-MM-DD'; today when omitted */
  defaultDate?: string;
  /** The athlete is entering their own run, which a coach has to verify */
  selfEntry?: boolean;
  disabled?: boolean;
  variant?: 'default' | 'outline';
}

export function AddRunButton({ disabled, variant = 'outline', ...props }: AddRunProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" variant={variant} size="sm" disabled={disabled} onClick={() => setOpen(true)}>
        <Timer className="mr-2 h-4 w-4" />
        Add Run
      </Button>
      {/* Mounted only while open: each opening starts a fresh run with a new run id */}
      {open && <AddRunDialog {...props} onClose={() => setOpen(false)} />}
    </>
  );
}

interface FormValues {
  athleteId: string;
  date: string;
  drillMetric: string;
  finalTime: string;
  splits: Record<string, string>;
  teamId: string;
}

function AddRunDialog({
  eventId, athleteId, defaultDate, selfEntry, onClose,
}: Omit<AddRunProps, 'disabled' | 'variant'> & { onClose: () => void }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  // Kept across retries so the server can refuse a second copy
  const [runId] = useState(() => crypto.randomUUID());
  const [error, setError] = useState<string | null>(null);
  const { register, handleSubmit, setValue, watch } = useForm<FormValues>({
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
  const { data: allAthletes } = useQuery<any[]>({
    queryKey: ['/api/athletes'],
    enabled: !athleteId && !eventId,
  });
  const eligible: readonly string[] = EVENT_DATA_ENTRY_REGISTRATION_STATUSES;
  const athletes = eventId
    ? (registrations ?? [])
        .filter((r) => eligible.includes(r.status))
        .map((r) => ({ id: r.userId, fullName: r.userFullNameSnapshot }))
    : (allAthletes ?? []).map((a) => ({ ...a, fullName: a.fullName || 'Unknown' }));

  // Only asked when the athlete is on several teams: the server cannot pick one
  const { data: activeTeams } = useQuery<Array<{ teamId: string; teamName: string }>>({
    queryKey: [`/api/athletes/${values.athleteId}/active-teams?date=${values.date}`],
    enabled: !eventId && !!values.athleteId && !!values.date,
  });
  const needsTeam = !eventId && (activeTeams?.length ?? 0) > 1;

  const save = useMutation({
    mutationFn: async (body: object) => {
      const url = eventId ? `/api/events/${eventId}/runs` : '/api/measurements/runs';
      return (await apiRequest('POST', url, body)).json();
    },
    onSuccess: () => saved(),
    // 409: an earlier try of this same run got through and only its answer was lost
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
    onClose();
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
    save.mutate(parsed.data);
  });

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Add Run</DialogTitle>
          <DialogDescription>
            {selfEntry
              ? 'Your times stay unverified until a coach verifies each one.'
              : 'Enter the final time and any gate splits. Fly times and top speed are worked out for you.'}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={submit} noValidate className="space-y-4">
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
              <Label htmlFor="run-team">Team</Label>
              <Select value={values.teamId} onValueChange={(v) => setValue('teamId', v)}>
                <SelectTrigger id="run-team"><SelectValue placeholder="Choose a team" /></SelectTrigger>
                <SelectContent>
                  {activeTeams!.map((t) => (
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

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save run'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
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
