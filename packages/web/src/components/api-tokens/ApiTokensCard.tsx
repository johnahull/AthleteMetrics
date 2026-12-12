import { useState } from "react";
import { Copy, KeyRound, Plus } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/lib/auth";
import { errorMessage, useApiTokens, useCreateApiToken, useRevokeApiToken } from "@/lib/api-tokens-api";
import { TokenList } from "./TokenTable";

type Scope = "read" | "read_write";
type Days = 30 | 90 | 365;

/** Personal API tokens for AI agents (AM-FEAT-036). Shown only to coaches and org admins; the server enforces it too. */
export function ApiTokensCard() {
  const { userOrganizations } = useAuth();
  const { toast } = useToast();
  const canHaveTokens = !!userOrganizations?.some((o) => o.role === "coach" || o.role === "org_admin");
  const { data, isLoading, isError } = useApiTokens(canHaveTokens);
  const create = useCreateApiToken();
  const revoke = useRevokeApiToken();

  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [scope, setScope] = useState<Scope>("read");
  const [days, setDays] = useState<Days>(90);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);

  if (!canHaveTokens) return null;

  const reset = () => {
    create.reset(); // the mutation state holds the token too
    setName(""); setScope("read"); setDays(90); setPassword(""); setError(null); setSecret(null);
  };
  const onOpenChange = (next: boolean) => {
    if (!next && secret) return; // the secret is shown once: only Done closes the dialog
    setOpen(next);
    if (!next) reset();
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const created = await create.mutateAsync({ name, scope, expiresInDays: days, password });
      setPassword("");
      setSecret(created.token);
    } catch (err) {
      setError(errorMessage(err, "Failed to create the token"));
    }
  };

  const command = secret
    ? `claude mcp add --transport http athletemetrics ${window.location.origin}/mcp --header "Authorization: Bearer ${secret}"`
    : "";
  const copy = (text: string) =>
    navigator.clipboard.writeText(text).then(
      () => toast({ title: "Copied" }),
      () => toast({ title: "Copy failed", description: "Select the text and copy it by hand.", variant: "destructive" }),
    );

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
    <Card data-testid="api-tokens-card">
      <CardHeader>
        <div className="flex items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2"><KeyRound className="h-5 w-5" /> API tokens</CardTitle>
          <Button size="sm" onClick={() => setOpen(true)} data-testid="create-api-token">
            <Plus className="mr-1 h-4 w-4" /> New token
          </Button>
        </div>
        <CardDescription>
          Let an AI agent such as Claude read your organizations' data over MCP. The endpoint is live only when the server has
          MCP enabled and your organization has switched AI agent access on.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <p className="text-sm text-muted-foreground">Loading tokens...</p>
        ) : isError ? (
          <p role="alert" className="text-sm text-destructive">Could not load your tokens. Reload the page to try again.</p>
        ) : tokens.length === 0 ? (
          <p className="text-sm text-muted-foreground" data-testid="no-api-tokens">No active tokens.</p>
        ) : (
          <TokenList tokens={tokens} onRevoke={handleRevoke} />
        )}
      </CardContent>

      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className={secret ? "[&>button]:hidden" : undefined}>
          {secret ? (
            <>
              <DialogHeader>
                <DialogTitle>Token created</DialogTitle>
                <DialogDescription>Copy it now. It is shown only once and cannot be retrieved later.</DialogDescription>
              </DialogHeader>
              <div className="space-y-3">
                <div className="flex items-start gap-2">
                  <code className="min-w-0 flex-1 break-all rounded bg-muted p-2 text-xs" data-testid="new-token-value">{secret}</code>
                  <Button variant="outline" size="icon" aria-label="Copy token" onClick={() => copy(secret)}>
                    <Copy className="h-4 w-4" />
                  </Button>
                </div>
                <div>
                  <Label>Add it to Claude Code</Label>
                  <div className="mt-1 flex items-start gap-2">
                    <code className="min-w-0 flex-1 break-all rounded bg-muted p-2 text-xs" data-testid="mcp-command">{command}</code>
                    <Button variant="outline" size="icon" aria-label="Copy command" onClick={() => copy(command)}>
                      <Copy className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              </div>
              <DialogFooter>
                <Button onClick={() => { setOpen(false); reset(); }}>Done</Button>
              </DialogFooter>
            </>
          ) : (
            <form onSubmit={submit} className="space-y-4">
              <DialogHeader>
                <DialogTitle>New API token</DialogTitle>
                <DialogDescription>Anyone holding the token can act as you, so keep it secret.</DialogDescription>
              </DialogHeader>
              <div className="space-y-2">
                <Label htmlFor="token-name">Name</Label>
                <Input id="token-name" value={name} maxLength={100} placeholder="Laptop Claude" onChange={(e) => setName(e.target.value)} />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-2">
                  <Label htmlFor="token-scope">Access</Label>
                  <Select value={scope} onValueChange={(v) => setScope(v as Scope)}>
                    <SelectTrigger id="token-scope"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="read">Read only</SelectItem>
                      <SelectItem value="read_write">Read and write</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="token-expiry">Expires</Label>
                  <Select value={String(days)} onValueChange={(v) => setDays(Number(v) as Days)}>
                    <SelectTrigger id="token-expiry"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="30">In 30 days</SelectItem>
                      <SelectItem value="90">In 90 days</SelectItem>
                      <SelectItem value="365">In 1 year</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="token-password">Account password</Label>
                <Input id="token-password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
                <p className="text-xs text-muted-foreground">Needed again because a token skips two-step sign-in.</p>
              </div>
              {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
                <Button type="submit" disabled={!name.trim() || !password || create.isPending} data-testid="submit-api-token">
                  {create.isPending ? "Creating..." : "Create token"}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </Card>
  );
}
