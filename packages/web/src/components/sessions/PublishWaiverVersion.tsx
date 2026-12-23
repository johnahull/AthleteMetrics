import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { useToast } from "@/hooks/use-toast";
import type { ApiError } from "@/lib/api";
import { isStale, usePublishWaiverVersion } from "@/lib/session-settings-api";

/** Publishes the next waiver version; the admin must choose whether earlier signatures still count (AM-FEAT-038, O3) */
export function PublishWaiverVersion({ organizationId, currentVersion, oldestAcceptedVersion }: {
  organizationId: string; currentVersion: number; oldestAcceptedVersion: number;
}) {
  const { toast } = useToast();
  const publish = usePublishWaiverVersion(organizationId);
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState("");
  // The version the admin saw when opening the dialog, also if a newer one loads behind it
  const [seenVersion, setSeenVersion] = useState(currentVersion);

  const start = () => {
    setChoice("");
    setSeenVersion(currentVersion);
    setOpen(true);
  };

  const confirm = async () => {
    try {
      const saved = await publish.mutateAsync({ everyoneMustSignAgain: choice === "everyone", expectedCurrentVersion: seenVersion });
      setOpen(false);
      toast({ title: `Waiver version ${saved.waiverCurrentVersion} published` });
    } catch (err) {
      const stale = isStale(err as ApiError);
      if (stale) setOpen(false);
      toast({ title: stale ? "Someone else published a newer version" : "Waiver version not published", description: (err as Error).message, variant: "destructive" });
    }
  };

  return (
    <div className="flex flex-col gap-3 rounded-lg border p-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="text-sm">
        <p className="font-medium">Current waiver version: {currentVersion}</p>
        <p className="text-muted-foreground">
          {oldestAcceptedVersion === currentVersion
            ? "Only this version counts as signed."
            : `Signatures of version ${oldestAcceptedVersion} and later count.`}
        </p>
      </div>
      <Button type="button" variant="outline" onClick={start}>Publish new waiver version</Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Publish waiver version {seenVersion + 1}?</DialogTitle>
            <DialogDescription>
              Do this after you change the waiver text. If the waiver link changed, save it first. This cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <RadioGroup value={choice} onValueChange={setChoice} aria-label="Who must sign the new version">
            <div className="flex items-start gap-3">
              <RadioGroupItem value="everyone" id="waiver-everyone" className="mt-0.5" />
              <Label htmlFor="waiver-everyone" className="leading-normal">Everyone must sign again</Label>
            </div>
            <div className="flex items-start gap-3">
              <RadioGroupItem value="new-only" id="waiver-new-only" className="mt-0.5" />
              <Label htmlFor="waiver-new-only" className="leading-normal">Earlier signatures still count; only new athletes sign this version</Label>
            </div>
          </RadioGroup>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="button" onClick={confirm} disabled={!choice || publish.isPending}>Publish version {seenVersion + 1}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
