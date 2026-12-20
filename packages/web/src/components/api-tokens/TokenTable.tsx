import { format } from "date-fns";
import { Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmationDialog } from "@/components/ui/confirmation-dialog";
import type { ApiTokenRow } from "@/lib/api-tokens-api";

const day = (iso: string) => format(new Date(iso), "MMM d, yyyy");

/** Token rows shared by the personal list and the organization admin's list; `ownerName` is set only in the latter */
export function TokenList({ tokens, onRevoke }: { tokens: Array<ApiTokenRow & { ownerName?: string }>; onRevoke: (id: string) => void }) {
  return (
    <ul className="divide-y" data-testid="api-token-list">
      {tokens.map((t) => (
        <li key={t.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3 text-sm" data-testid="api-token-row">
          <div className="min-w-0 flex-1">
            {t.ownerName && <div className="font-medium">{t.ownerName}</div>}
            <div className={t.ownerName ? "text-muted-foreground" : "font-medium"}>{t.name}</div>
            <code className="text-xs text-muted-foreground">{t.tokenPrefix}…</code>
          </div>
          <Badge variant={t.scope === "read" ? "secondary" : "outline"}>{t.scope === "read" ? "Read only" : "Read and write"}</Badge>
          <div className="text-xs text-muted-foreground">
            <div>{t.lastUsedAt ? `Last used ${day(t.lastUsedAt)}` : "Never used"}</div>
            <div>Expires {day(t.expiresAt)}</div>
          </div>
          <ConfirmationDialog
            title="Revoke this token?"
            description={`Anything using "${t.name}" stops working immediately. This cannot be undone.`}
            confirmText="Revoke"
            onConfirm={() => onRevoke(t.id)}
          >
            <Button variant="ghost" size="icon" aria-label={`Revoke ${t.name}`}>
              <Trash2 className="h-4 w-4" />
            </Button>
          </ConfirmationDialog>
        </li>
      ))}
    </ul>
  );
}
