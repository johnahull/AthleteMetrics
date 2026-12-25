import { useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useSessionClearance } from "@/lib/session-athletes-api";
import { ClearanceLabel } from "./ClearanceBadge";

export interface ChosenAthlete { athleteId: string; name: string }

/** Search and choose one member of the organization, coaches and admins included */
export function AthleteList({ organizationId, excludedIds = [], disabled = false, onChoose }: {
  organizationId: string; excludedIds?: string[]; disabled?: boolean; onChoose: (athlete: ChosenAthlete) => void;
}) {
  const { data, isError } = useSessionClearance(organizationId);
  const [search, setSearch] = useState("");
  const found = data?.athletes.filter((a) => !excludedIds.includes(a.athleteId) && a.name.toLowerCase().includes(search.trim().toLowerCase()));
  return (
    <div className="space-y-3">
      <Input aria-label="Search athletes" placeholder="Search by name" className="h-11" value={search} onChange={(e) => setSearch(e.target.value)} autoComplete="off" />
      {isError ? <Alert variant="destructive"><AlertDescription>The athletes could not be loaded. Close this window and try again.</AlertDescription></Alert>
        : !found ? <p role="status" className="text-muted-foreground">Loading athletes...</p>
        : found.length === 0 ? <p role="status" className="text-muted-foreground">No athlete found.</p>
        : (
          <ul className="max-h-[50vh] divide-y overflow-y-auto rounded-md border">
            {found.map((a) => (
              <li key={a.athleteId}>
                <Button variant="ghost" className="h-auto min-h-12 w-full justify-between gap-2 whitespace-normal rounded-none text-left" disabled={disabled} onClick={() => onChoose(a)}>
                  <span className="min-w-0 break-words">{a.name}</span>
                  {a.status !== "cleared" && <ClearanceLabel status={a.status} />}
                </Button>
              </li>
            ))}
          </ul>
        )}
    </div>
  );
}
