import type { ReactNode } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { day } from "@/lib/session-format";

/** Pieces of the dialogs that change several dates at once (AM-FEAT-038): programs and repeating sessions. Each is mounted while it is open. */

export const longDay = (date: string) => day(date, "EEE, MMM d");

export function ChangeDialog({ title, description, onClose, children }: { title: string; description: string; onClose: () => void; children: ReactNode }) {
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  );
}

export const Refusal = ({ message }: { message: string | null | undefined }) => (message ? <Alert variant="destructive"><AlertDescription>{message}</AlertDescription></Alert> : null);

/** Nothing without dates */
export function DateSection({ title, dates }: { title: string; dates: Array<{ key: string; text: string }> }) {
  if (dates.length === 0) return null;
  return (
    <section>
      <h3 className="mb-1 text-sm font-semibold">{title} ({dates.length})</h3>
      <ul className="space-y-1 text-sm">{dates.map((d) => <li key={d.key} className="break-words">{d.text}</li>)}</ul>
    </section>
  );
}

export function Confirm({ change, label, destructive, onSaved }: { change: { isPending: boolean; back: () => void; save: (onSaved: () => void) => void }; label: string; destructive?: boolean; onSaved: () => void }) {
  return (
    <div className="flex flex-wrap justify-end gap-2">
      <Button variant="outline" className="h-11" disabled={change.isPending} onClick={change.back}>Back</Button>
      <Button variant={destructive ? "destructive" : "default"} className="h-11" disabled={change.isPending} onClick={() => change.save(onSaved)}>{label}</Button>
    </div>
  );
}
