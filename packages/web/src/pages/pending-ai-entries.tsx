/**
 * Pending AI entries (AM-FEAT-036): measurements an AI agent pushed over MCP stay unverified until a coach
 * or org admin of the organization reviews and verifies them here.
 */
import { useState } from "react";
import { format } from "date-fns";
import { Bot, Loader2 } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/lib/auth";
import { errorMessage, useBulkVerify, usePendingAiEntries } from "@/lib/api-tokens-api";
import { toCalendarDate } from "@/utils/date-utils";

const calendarDay = (value: string) => {
  const date = toCalendarDate(value);
  return date ? format(date, "MMM d, yyyy") : value;
};

export default function PendingAiEntriesPage() {
  const { userOrganizations, organizationContext, isLoading: authLoading, organizationsLoading } = useAuth();
  const { toast } = useToast();
  const orgs = (userOrganizations ?? []).filter((o) => o.role === "coach" || o.role === "org_admin");
  const [chosen, setChosen] = useState<string | undefined>();
  const organizationId = chosen ?? orgs.find((o) => o.organizationId === organizationContext)?.organizationId ?? orgs[0]?.organizationId;

  const { data: rows, isSuccess, isError, refetch } = usePendingAiEntries(organizationId);
  const bulkVerify = useBulkVerify(organizationId ?? "");
  const [selected, setSelected] = useState<string[]>([]);

  const pending = rows ?? [];
  // Rows verified elsewhere drop out of the list; never send an id that is no longer shown
  const chosenIds = selected.filter((id) => pending.some((r) => r.id === id));
  const allSelected = pending.length > 0 && chosenIds.length === pending.length;

  const toggle = (id: string, on: boolean) => setSelected(on ? [...chosenIds, id] : chosenIds.filter((x) => x !== id));

  const verify = async () => {
    try {
      const result = await bulkVerify.mutateAsync(chosenIds);
      setSelected([]);
      if (result.failed > 0) {
        const first = result.errors?.[0];
        toast({
          title: "Partly verified",
          description: `${result.verified} verified, ${result.failed} failed${first ? `: ${typeof first === "string" ? first : first.message}` : ""}`,
          variant: "destructive",
        });
      } else {
        toast({ title: "Verified", description: `${result.verified} ${result.verified === 1 ? "entry" : "entries"} verified` });
      }
    } catch (err) {
      toast({ title: "Error", description: errorMessage(err, "Failed to verify the entries"), variant: "destructive" });
    }
  };

  if (authLoading || organizationsLoading) {
    return <p className="p-6 text-sm text-muted-foreground">Loading...</p>;
  }
  if (orgs.length === 0) {
    return (
      <p className="p-6 text-sm text-muted-foreground" data-testid="not-a-coach">
        Pending AI entries are for coaches and organization admins.
      </p>
    );
  }

  return (
    <div className="mx-auto max-w-4xl space-y-4 px-4 py-6">
      <div className="flex items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-full bg-primary/10">
          <Bot className="h-5 w-5 text-primary" />
        </div>
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Pending AI entries</h1>
          <p className="text-muted-foreground">Measurements an AI agent added. Check them, then verify.</p>
        </div>
      </div>

      {orgs.length > 1 && (
        <div className="max-w-xs space-y-2">
          <Label htmlFor="pending-org">Organization</Label>
          <Select value={organizationId} onValueChange={(v) => { setChosen(v); setSelected([]); }}>
            <SelectTrigger id="pending-org"><SelectValue /></SelectTrigger>
            <SelectContent>
              {orgs.map((o) => <SelectItem key={o.organizationId} value={o.organizationId}>{o.organizationName}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      )}

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle>Waiting for review</CardTitle>
              <CardDescription>{isSuccess ? `${pending.length} ${pending.length === 1 ? "entry" : "entries"}` : isError ? "Could not load" : "Loading..."}</CardDescription>
            </div>
            <Button onClick={verify} disabled={chosenIds.length === 0 || bulkVerify.isPending} data-testid="verify-selected">
              {bulkVerify.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Verify selected ({chosenIds.length})
            </Button>
          </div>
        </CardHeader>
        <CardContent className="px-3 sm:px-6">
          {isError ? (
            <div role="alert" className="space-y-2 text-sm">
              <p className="text-destructive">Could not load the pending entries.</p>
              <Button variant="outline" size="sm" onClick={() => refetch()}>Try again</Button>
            </div>
          ) : !isSuccess ? (
            <p className="text-sm text-muted-foreground" data-testid="pending-entries-loading">Loading...</p>
          ) : pending.length === 0 ? (
            <p className="text-sm text-muted-foreground" data-testid="no-pending-entries">No entries waiting for review.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-10">
                    <Checkbox
                      aria-label="Select all"
                      checked={allSelected}
                      onCheckedChange={(on) => setSelected(on === true ? pending.map((r) => r.id) : [])}
                    />
                  </TableHead>
                  <TableHead>Athlete</TableHead>
                  <TableHead>Metric</TableHead>
                  <TableHead>Value</TableHead>
                  <TableHead className="hidden sm:table-cell">Date</TableHead>
                  <TableHead className="hidden md:table-cell">Pushed on</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {pending.map((r) => (
                  <TableRow key={r.id} data-testid="pending-entry-row">
                    <TableCell>
                      <Checkbox
                        aria-label={`Select ${r.user.fullName} ${r.metric}`}
                        checked={chosenIds.includes(r.id)}
                        onCheckedChange={(on) => toggle(r.id, on === true)}
                      />
                    </TableCell>
                    <TableCell className="font-medium">
                      {r.user.fullName}
                      <div className="text-xs font-normal text-muted-foreground sm:hidden">{calendarDay(r.date)}</div>
                    </TableCell>
                    <TableCell className="break-all text-xs sm:break-normal sm:text-sm">{r.metric}</TableCell>
                    <TableCell>{r.value} {r.units}</TableCell>
                    <TableCell className="hidden sm:table-cell">{calendarDay(r.date)}</TableCell>
                    <TableCell className="hidden md:table-cell">{format(new Date(r.createdAt), "MMM d, yyyy")}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
