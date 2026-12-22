import { Badge } from "@/components/ui/badge";
import { useSessionClearance } from "@/lib/session-athletes-api";
import type { SessionClearance } from "@shared/session-athletes";

const LABEL: Record<SessionClearance, string> = { cleared: "Cleared", paused: "Paused", needs_consent: "Needs parental consent", needs_age_group: "Needs age group" };

export function ClearanceLabel({ status }: { status: SessionClearance }) {
  return <Badge variant={status === "cleared" ? "outline" : "secondary"} className="whitespace-nowrap">{LABEL[status]}</Badge>;
}

/** Whether an athlete can book sessions, for the athlete list. Shows nothing with Sessions off or for a non-coach. */
export function ClearanceBadge({ organizationId, athleteId }: { organizationId: string | null | undefined; athleteId: string }) {
  const { data } = useSessionClearance(organizationId);
  const status = data?.athletes?.find((a) => a.athleteId === athleteId)?.status;
  return status ? <ClearanceLabel status={status} /> : null;
}
