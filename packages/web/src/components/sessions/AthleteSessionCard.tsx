import type { SessionAgeGroup, SessionAthleteView, SessionStatusInput } from "@shared/session-athletes";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import type { ApiError } from "@/lib/api";
import { useSessionAthleteMutations, useSessionInfo } from "@/lib/session-athletes-api";
import { levelsText } from "@/lib/session-format";
import { AttendanceSection } from "./AttendanceSection";
import { ClearanceLabel } from "./ClearanceBadge";
import { SafetyInfoSection } from "./SafetyInfoSection";
import { ASK_ANOTHER_COACH, WaiverSection } from "./WaiverSection";

const NOT_SET = "none";

function StatusSection({ organizationId, athleteId, coach }: {
  organizationId: string; athleteId: string; coach: NonNullable<SessionAthleteView["coach"]>;
}) {
  const { toast } = useToast();
  const { setStatus } = useSessionAthleteMutations(organizationId, athleteId);
  const paused = !!coach.pausedAt;
  const groupId = `session-group-${organizationId}`;
  const change = (body: SessionStatusInput) => setStatus.mutate(body, {
    onError: (error) => toast({ title: "Change not saved", description: error.message, variant: "destructive" }),
  });

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="font-medium">Booking</h4>
        <ClearanceLabel status={coach.status} />
        {coach.canEdit && (
          <Button variant="outline" size="sm" className="ml-auto" disabled={setStatus.isPending} onClick={() => change({ paused: !paused })}>
            {paused ? "Resume" : "Pause"}
          </Button>
        )}
      </div>
      {coach.levels.length > 0 && <p className="text-sm">Level today: {levelsText(coach.levels)}</p>}
      <p className="text-sm text-muted-foreground">
        {paused
          ? "The athlete cannot book. Bookings made before the pause are kept. The family is not told why."
          : "Pausing stops new bookings and keeps existing ones."}
      </p>
      {!coach.canEdit && <p className="text-sm">{ASK_ANOTHER_COACH}</p>}
      {coach.canEdit && !coach.birthDate && (
        <div className="space-y-1 sm:max-w-xs">
          <Label htmlFor={groupId}>Age group (no date of birth on file)</Label>
          <Select
            value={coach.coachSetGroup ?? NOT_SET}
            onValueChange={(v) => change({ coachSetGroup: v === NOT_SET ? null : (v as SessionAgeGroup) })}
            disabled={setStatus.isPending}
          >
            <SelectTrigger id={groupId}><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={NOT_SET}>Not set (cannot book)</SelectItem>
              <SelectItem value="youth">Youth (under 18)</SelectItem>
              <SelectItem value="adult">Adult (18 and over)</SelectItem>
            </SelectContent>
          </Select>
        </div>
      )}
    </div>
  );
}

/**
 * An athlete's session status, waivers and safety info, one block per organization with Sessions on (AM-FEAT-038).
 * The server decides what the viewer gets: a coach everything, the athlete and a linked parent only the safety info.
 * Shows nothing when it refuses (404), and an error when loading fails, so a missing emergency contact is never taken for none.
 */
export function AthleteSessionCard({ athleteId, className }: { athleteId: string; className?: string }) {
  const { data, error } = useSessionInfo(athleteId);
  const organizations = data?.organizations;
  if (!data && error && (error as ApiError).status !== 404) {
    return (
      <Alert variant="destructive" className={className}>
        <AlertDescription>The session information and emergency contact could not be loaded. Reload the page to try again.</AlertDescription>
      </Alert>
    );
  }
  if (!organizations?.length) return null;
  const hasCoachView = organizations.some((o) => o.coach);

  return (
    <Card className={className} data-testid="athlete-session-card">
      <CardHeader>
        <CardTitle>{hasCoachView ? "Sessions" : "Emergency contact"}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-6">
        {organizations.map(({ organizationId, organizationName, coach, safety }) => (
          <div key={organizationId} role="group" aria-label={organizationName} className="space-y-6">
            {organizations.length > 1 && <h3 className="font-semibold">{organizationName}</h3>}
            {coach && <StatusSection organizationId={organizationId} athleteId={athleteId} coach={coach} />}
            {coach && <WaiverSection organizationId={organizationId} athleteId={athleteId} coach={coach} />}
            {safety && <SafetyInfoSection organizationId={organizationId} athleteId={athleteId} safety={safety} hideHeading={!hasCoachView} />}
            {coach && <AttendanceSection organizationId={organizationId} athleteId={athleteId} />}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
