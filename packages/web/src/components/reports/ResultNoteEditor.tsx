import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/hooks/use-toast";
import { resultNoteDraftsKey, useUpdateResultNotes, type ResultNotesChange } from "@/lib/reports-api";
import { RESULT_NOTE_MAX } from "@shared/result-notes";
import type { MetricResultNote } from "@/types/report-types";

interface Props {
  reportId: string;
  metricCode: string;
  result: MetricResultNote;
  onUpdated: (resultNotes: Record<string, MetricResultNote>) => void;
}

/** Coach-only inline edit of one metric's result note (AM-FEAT-033). */
export function ResultNoteEditor({ reportId, metricCode, result, onUpdated }: Props) {
  const { toast } = useToast();
  const save = useUpdateResultNotes(reportId);
  const edited = result.autoNote !== undefined || !!result.stale;
  const [open, setOpen] = useState(false);
  // Only a note the coach wrote is edited in place; an automatic note stays the placeholder
  const coachText = result.autoNote !== undefined && !result.hidden ? result.note ?? "" : "";
  const [text, setText] = useState(coachText);
  const [hidden, setHidden] = useState(!!result.hidden);

  // An unsaved AI draft for this metric (set by the "Draft notes with AI" button). It only fills the box.
  const queryClient = useQueryClient();
  const { data: drafts } = useQuery<Record<string, string>>({ queryKey: resultNoteDraftsKey(reportId), queryFn: async () => ({}), enabled: false });
  const draft = drafts?.[metricCode];
  const clearDraft = () =>
    queryClient.setQueryData<Record<string, string>>(resultNoteDraftsKey(reportId), (d) => {
      const { [metricCode]: _gone, ...rest } = d ?? {};
      return rest;
    });
  useEffect(() => {
    if (draft === undefined) return;
    setText(draft);
    setHidden(false);
    setOpen(true);
  }, [draft]);

  const send = (change: ResultNotesChange) =>
    save.mutate(change, {
      onSuccess: (data) => {
        onUpdated(data.resultNotes);
        clearDraft();
        setOpen(false);
      },
      onError: (error: Error) => toast({ variant: "destructive", title: "Could not save note", description: error.message }),
    });

  const open_ = () => { setText(coachText); setHidden(!!result.hidden); setOpen(true); };

  return (
    <div className="mb-2 text-xs" data-testid="result-note-editor">
      {result.stale && (
        <p className="text-amber-700" data-testid="result-note-stale">
          Stale: this result changed since your note was written, so the automatic note shows.
        </p>
      )}
      {result.hidden && <p className="text-muted-foreground" data-testid="result-note-hidden">Hidden from readers: not representative of this day.</p>}
      {!open ? (
        <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs" onClick={open_}>
          Edit note
        </Button>
      ) : (
        <div className="mt-1 space-y-2">
          {draft !== undefined && (
            <p className="text-amber-700" data-testid="result-note-draft-label">AI draft, not saved. Edit it, save it, or discard it.</p>
          )}
          <Textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            maxLength={RESULT_NOTE_MAX}
            placeholder={result.autoNote ?? result.note ?? "Automatic note"}
            aria-label={`Result note for ${metricCode}`}
            rows={3}
          />
          <div className="text-muted-foreground" data-testid="result-note-counter">{text.length}/{RESULT_NOTE_MAX}</div>
          <label className="flex items-center gap-2">
            <Checkbox checked={hidden} onCheckedChange={(v) => setHidden(v === true)} aria-label="Not representative of this day" />
            Not representative of this day
          </label>
          <div className="flex gap-2">
            <Button type="button" size="sm" disabled={save.isPending} onClick={() => send({ [metricCode]: { text, hidden } })}>Save</Button>
            {edited && (
              <Button type="button" size="sm" variant="outline" disabled={save.isPending} onClick={() => send({ [metricCode]: null })}>
                Reset to automatic
              </Button>
            )}
            {draft !== undefined && (
              <Button type="button" size="sm" variant="outline" onClick={() => { clearDraft(); setOpen(false); }}>Discard draft</Button>
            )}
            <Button type="button" size="sm" variant="ghost" onClick={() => { clearDraft(); setOpen(false); }}>Cancel</Button>
          </div>
        </div>
      )}
    </div>
  );
}
