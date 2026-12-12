import { useState } from "react";
import { Bot } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { useUpdateOrgAdminSettings } from "@/lib/organization-api";
import { errorMessage, useOrgApiTokens, useRevokeOrgApiToken } from "@/lib/api-tokens-api";
import { TokenList } from "./TokenTable";

/** Org admin switch for AI agent (MCP) access, with the data notice and the members' tokens (AM-FEAT-036) */
export function McpAccessCard({ organizationId, mcpEnabled }: { organizationId: string; mcpEnabled: boolean }) {
  const { toast } = useToast();
  const update = useUpdateOrgAdminSettings(organizationId);
  const { data, isLoading, isError } = useOrgApiTokens(organizationId);
  const revoke = useRevokeOrgApiToken(organizationId);
  const [noticeOpen, setNoticeOpen] = useState(false);
  const [accepted, setAccepted] = useState(false);

  const save = async (settings: { mcpEnabled: boolean; mcpNoticeAccepted?: true }) => {
    try {
      await update.mutateAsync(settings);
      setNoticeOpen(false);
      setAccepted(false);
      toast({ title: "Success", description: settings.mcpEnabled ? "AI agent access enabled" : "AI agent access disabled" });
    } catch (err) {
      toast({ title: "Error", description: errorMessage(err, "Failed to update AI agent access"), variant: "destructive" });
    }
  };

  const handleRevoke = async (id: string) => {
    try {
      await revoke.mutateAsync(id);
      toast({ title: "Token revoked" });
    } catch (err) {
      toast({ title: "Error", description: errorMessage(err, "Failed to revoke the token"), variant: "destructive" });
    }
  };

  const tokens = data?.tokens ?? [];
  return (
    <Card data-testid="mcp-access-card">
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Bot className="h-5 w-5" /> AI agent access (MCP)</CardTitle>
        <CardDescription>
          Lets coaches connect an AI agent of their choice to this organization's data with a personal token. Off by default.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-center justify-between gap-4">
          <Label htmlFor="mcp-switch">Allow AI agent access</Label>
          <Switch
            id="mcp-switch"
            aria-label="AI agent access"
            checked={mcpEnabled}
            disabled={update.isPending}
            onCheckedChange={(on) => (on ? setNoticeOpen(true) : save({ mcpEnabled: false }))}
          />
        </div>

        <div>
          <h3 className="mb-1 text-sm font-medium">Members' active tokens</h3>
          {isLoading ? (
            <p className="text-sm text-muted-foreground">Loading tokens...</p>
          ) : isError ? (
            <p role="alert" className="text-sm text-destructive">Could not load the members' tokens. Reload the page to try again.</p>
          ) : tokens.length === 0 ? (
            <p className="text-sm text-muted-foreground">No active tokens.</p>
          ) : (
            <TokenList tokens={tokens} onRevoke={handleRevoke} />
          )}
        </div>
      </CardContent>

      <Dialog open={noticeOpen} onOpenChange={(o) => { setNoticeOpen(o); if (!o) setAccepted(false); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Before you turn on AI agent access</DialogTitle>
            <DialogDescription>
              The organization's athletes' data (measurements, profiles, wellness responses, and coaching notes including injury
              and readiness notes, some about minors) will be sent to the AI provider each member chooses. No per-athlete AI or
              parental-consent check applies to MCP. The organization is responsible for informing parents and guardians. Your
              acceptance, as the organization admin, and the time of it are recorded.
            </DialogDescription>
          </DialogHeader>
          <div className="flex items-start gap-2">
            <Checkbox id="mcp-accept" checked={accepted} onCheckedChange={(c) => setAccepted(c === true)} />
            <Label htmlFor="mcp-accept" className="leading-snug">I accept this on behalf of the organization</Label>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => { setAccepted(false); setNoticeOpen(false); }}>Cancel</Button>
            <Button disabled={!accepted || update.isPending} onClick={() => save({ mcpEnabled: true, mcpNoticeAccepted: true })}>
              Enable AI agent access
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
