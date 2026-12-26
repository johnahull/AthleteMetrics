import type { ReactNode } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SESSION_CANCEL_NOTE_MAX } from "@shared/training-sessions";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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

export function Confirm({ change, label, destructive, disabled, onSaved }: { change: { isPending: boolean; back: () => void; save: (onSaved: () => void) => void }; label: string; destructive?: boolean; disabled?: boolean; onSaved: () => void }) {
  return (
    <div className="flex flex-wrap justify-end gap-2">
      <Button variant="outline" className="h-11" disabled={change.isPending} onClick={change.back}>Back</Button>
      <Button variant={destructive ? "destructive" : "default"} className="h-11" disabled={change.isPending || disabled} onClick={() => change.save(onSaved)}>{label}</Button>
    </div>
  );
}

/** The coach's line in the cancellation email */
export function CancelNote({ note, onChange }: { note: string; onChange: (note: string) => void }) {
  return (
    <div className="space-y-2">
      <Label htmlFor="cancel-note">Line for the email (optional)</Label>
      <Input id="cancel-note" value={note} maxLength={SESSION_CANCEL_NOTE_MAX} onChange={(e) => onChange(e.target.value)} aria-describedby="cancel-note-help" autoComplete="off" />
      <p id="cancel-note-help" className="text-sm text-muted-foreground">Logistics only, such as the reason. Every family reads it: no names and nothing about health.</p>
    </div>
  );
}

/** Dates to tick, in time order */
export function DateChecks({ legend, dates, isChosen, onToggle }: {
  legend: string; dates: Array<{ key: string; text: string; note?: string }>; isChosen: (key: string) => boolean; onToggle: (key: string) => void;
}) {
  return (
    <fieldset className="min-w-0">
      <legend className="mb-2 text-sm font-medium">{legend}</legend>
      <ul className="max-h-80 divide-y overflow-y-auto rounded-lg border bg-white">
        {dates.map((d) => (
          <li key={d.key}>
            <label className="flex min-h-11 items-center gap-3 px-3 py-2 text-sm">
              <Checkbox checked={isChosen(d.key)} onCheckedChange={() => onToggle(d.key)} />
              <span className="min-w-0 break-words">{d.text}{d.note && <span className="block text-muted-foreground">{d.note}</span>}</span>
            </label>
          </li>
        ))}
      </ul>
    </fieldset>
  );
}
