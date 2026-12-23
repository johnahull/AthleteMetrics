import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/hooks/use-toast";
import { resultNoteDraftsKey, useUpdateResultNotes, type ResolvedNotes } from "@/lib/reports-api";
import { RESULT_NOTE_MAX, type ResultNotesPatch, type StoredResultNotes } from "@shared/result-notes";
import type { MetricResultNote, UnratedNote } from "@/types/report-types";

interface Props {
  reportId: string;
  metricCode: string;
  /** Absent when the metric has no status */
  result?: MetricResultNote;
  /** The coach's note on a metric without a status */
  unrated?: UnratedNote;
  /** The stored entry: it still holds the text of a hidden or stale note, which the resolved notes leave out */
  stored?: StoredResultNotes[string];
  onUpdated: (notes: ResolvedNotes) => void;
}

/** Coach-only inline edit of one metric's result note (AM-FEAT-033), with or without a status. */
export function ResultNoteEditor({ reportId, metricCode, result, unrated, stored, onUpdated }: Props) {
  const { toast } = useToast();
  const save = useUpdateResultNotes(reportId);
  const { hidden: isHidden = false, stale = false } = result ?? unrated ?? {};
  const autoNote = result?.autoNote !== undefined ? result.autoNote : result?.note ?? null;
  const edited = !!stored || !!unrated || result?.autoNote !== undefined || stale;
  const [open, setOpen] = useState(false);
  // Only a note the coach wrote is edited in place; an automatic note stays the placeholder
  const shownText = isHidden || stale ? undefined : result ? (result.autoNote !== undefined ? result.note : undefined) : unrated?.note;
  const coachText = shownText ?? stored?.text ?? "";
  const [text, setText] = useState(coachText);
  const [hidden, setHidden] = useState(isHidden);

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

  const send = (change: ResultNotesPatch) =>
    save.mutate(change, {
      onSuccess: (data) => {
        onUpdated({ resultNotes: data.resultNotes, unratedNotes: data.unratedNotes });
        clearDraft();
        setOpen(false);
      },
      onError: (error: Error) => toast({ variant: "destructive", title: "Could not save note", description: error.message }),
    });

  // Text is sent only when it is being (re)saved: a checkbox-only change must not restamp an old note with today's status
  const saveNote = () => {
    const onlyHidden = text === coachText && hidden !== isHidden;
    send({ [metricCode]: { ...(onlyHidden ? {} : { text }), hidden, band: result?.band ?? null } });
  };

  const open_ = () => { setText(coachText); setHidden(isHidden); setOpen(true); };

  return (
    <div className="mb-2 text-xs" data-testid="result-note-editor">
      {stale && (
        <p className="text-amber-700" data-testid="result-note-stale">
          {autoNote
            ? "Stale: this result changed since your note was written, so the automatic note shows."
            : "Stale: this result changed since your note was written, so your note is not shown. Save it again to show it."}
        </p>
      )}
      {isHidden && <p className="text-muted-foreground" data-testid="result-note-hidden">Hidden from readers: not representative of this day.</p>}
      {!open ? (
        <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs" onClick={open_}>
          {edited || autoNote ? "Edit note" : "Add note"}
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
            placeholder={autoNote ?? "Write a note about this result"}
            aria-label={`Result note for ${metricCode}`}
            rows={3}
          />
          <div className="text-muted-foreground" data-testid="result-note-counter">{text.length}/{RESULT_NOTE_MAX}</div>
          <label className="flex items-center gap-2">
            <Checkbox checked={hidden} onCheckedChange={(v) => setHidden(v === true)} aria-label="Not representative of this day" />
            Not representative of this day
          </label>
          <div className="flex gap-2">
            <Button type="button" size="sm" disabled={save.isPending} onClick={saveNote}>Save</Button>
            {edited && (
              <Button type="button" size="sm" variant="outline" disabled={save.isPending} onClick={() => send({ [metricCode]: null })}>
                {autoNote ? "Reset to automatic" : "Remove note"}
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
