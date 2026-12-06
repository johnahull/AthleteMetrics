import { Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { useGenerateResultNoteDrafts } from "@/lib/reports-api";

interface Props {
  reportId: string;
  /** Same condition as CoachingInsightsCard: AI on for the organization and consent granted. */
  aiEnabled: boolean;
  aiConsentGranted?: boolean;
}

/** Coach-only: asks the AI to draft the result notes. The drafts fill each row's editor and are not saved. */
export function DraftResultNotesButton({ reportId, aiEnabled, aiConsentGranted = true }: Props) {
  const { toast } = useToast();
  const draft = useGenerateResultNoteDrafts(reportId);
  if (!aiEnabled || aiConsentGranted !== true) return null;
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={draft.isPending}
      onClick={() =>
        draft.mutate(undefined, {
          onSuccess: (data) => {
            if (Object.keys(data.drafts).length === 0) {
              toast({ title: "No drafts available", description: "The AI did not produce a usable note. The automatic notes stay." });
            }
          },
          onError: (error: Error) => toast({ variant: "destructive", title: "Could not draft notes", description: error.message }),
        })
      }
    >
      <Sparkles className="mr-2 h-4 w-4" />
      {draft.isPending ? "Drafting..." : "Draft notes with AI"}
    </Button>
  );
}
