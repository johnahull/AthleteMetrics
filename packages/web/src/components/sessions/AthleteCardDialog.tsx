import { Alert, AlertDescription } from "@/components/ui/alert";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { day } from "@/lib/session-format";
import { useSessionInfo } from "@/lib/session-athletes-api";
import { PhoneLink } from "./PhoneLink";
import { SafetyInfoSection } from "./SafetyInfoSection";
import { WaiverSection } from "./WaiverSection";

function AthleteCard({ athleteId, organizationId }: { athleteId: string; organizationId: string }) {
  const { data, isError } = useSessionInfo(athleteId);
  const info = data?.organizations.find((o) => o.organizationId === organizationId);
  // An error also when old data is shown: a new allergy must not be missed
  if (isError || (data && !info?.coach)) {
    return <Alert variant="destructive"><AlertDescription>This card could not be loaded. The athlete may have left the organization. Close it and try again.</AlertDescription></Alert>;
  }
  if (!info?.coach) return <p role="status" className="text-muted-foreground">Loading...</p>;
  const { coach, safety } = info;

  return (
    <div className="space-y-6">
      <dl className="grid gap-3 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-muted-foreground">Date of birth</dt>
          <dd>{coach.birthDate ? day(coach.birthDate, "MMMM d, yyyy") : "Not on file"}</dd>
        </div>
        {coach.parents && (
          <div>
            <dt className="text-muted-foreground">Parent phone</dt>
            {coach.parents.flatMap((p) => p.phones.map((phone) => <dd key={`${p.name}${phone}`}>{p.name} <PhoneLink phone={phone} /></dd>))}
            {coach.parents.every((p) => p.phones.length === 0) && <dd>No parent phone on file</dd>}
          </div>
        )}
      </dl>
      {safety ? <SafetyInfoSection organizationId={organizationId} athleteId={athleteId} safety={safety} />
        : <p className="text-sm text-muted-foreground">Only coaches and admins of this organization see phone numbers and medical notes.</p>}
      <WaiverSection organizationId={organizationId} athleteId={athleteId} coach={coach} />
    </div>
  );
}

/** What a coach needs in an emergency (R3), and the waiver */
export function AthleteCardDialog({ athlete, organizationId, onClose }: {
  athlete: { athleteId: string; name: string } | null; organizationId: string; onClose: () => void;
}) {
  return (
    <Dialog open={!!athlete} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{athlete?.name}</DialogTitle>
          <DialogDescription>Tap a phone number to call.</DialogDescription>
        </DialogHeader>
        {athlete && <AthleteCard athleteId={athlete.athleteId} organizationId={organizationId} />}
      </DialogContent>
    </Dialog>
  );
}
