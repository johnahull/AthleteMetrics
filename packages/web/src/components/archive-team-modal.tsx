import type { z } from "zod";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage, FormDescription } from "@/components/ui/form";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { archiveTeamSchema, type ArchiveTeam, type Team } from "@shared/schema";
import { getCurrentSeason } from "@shared/season-utils";
import { AlertTriangle } from "lucide-react";
import { useContextualLabels } from "@/hooks/useContextualLabels";

interface ArchiveTeamModalProps {
  team: Team;
  isOpen: boolean;
  onClose: () => void;
  onConfirm: (data: ArchiveTeam) => void;
  isLoading?: boolean;
}


export default function ArchiveTeamModal({
  team,
  isOpen,
  onClose,
  onConfirm,
  isLoading = false
}: ArchiveTeamModalProps) {
  const labels = useContextualLabels();
  const form = useForm<z.input<typeof archiveTeamSchema>, unknown, ArchiveTeam>({
    resolver: zodResolver(archiveTeamSchema),
    defaultValues: {
      teamId: team?.id || "",
      season: team?.season || getCurrentSeason(),
      archiveDate: new Date(),
    },
  });

  // Early return if team is null
  if (!team) {
    return null;
  }

  const handleSubmit = (data: ArchiveTeam) => {
    onConfirm(data);
  };

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Archive {labels.team}: {team.name}</DialogTitle>
          <DialogDescription>
            Archiving will freeze this {labels.team.toLowerCase()}'s roster and analytics.
            Future measurements won't appear in this {labels.team.toLowerCase()}'s data.
          </DialogDescription>
        </DialogHeader>

        <Form {...form}>
          <form onSubmit={form.handleSubmit(handleSubmit)} className="space-y-4">
            <FormField
              control={form.control}
              name="season"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Season Designation</FormLabel>
                  <FormControl>
                    <Input 
                      {...field}
                      placeholder="e.g., 2024-Fall Soccer"
                      disabled={isLoading}
                      data-testid="input-archive-season"
                    />
                  </FormControl>
                  <FormDescription>
                    This will be saved as the team's final season
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="archiveDate"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Archive Date</FormLabel>
                  <FormControl>
                    <Input
                      type="date"
                      min="1970-01-01"
                      disabled={isLoading}
                      data-testid="input-archive-date"
                      value={field.value instanceof Date ? field.value.toISOString().split('T')[0] : ""}
                      onChange={(e) => field.onChange(new Date(e.target.value))}
                    />
                  </FormControl>
                  <FormDescription>
                    Measurements after this date won't count for this team
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />

            <Alert>
              <AlertTriangle className="h-4 w-4" />
              <AlertTitle>Archive Effects</AlertTitle>
              <AlertDescription>
                <ul className="list-disc list-inside space-y-1 mt-2">
                  <li>{labels.team} roster will be frozen as of the archive date</li>
                  <li>Analytics will exclude measurements taken after archive date</li>
                  <li>{labels.team} can be unarchived later if needed</li>
                  <li>Current {labels.team.toLowerCase()} members will be marked as inactive</li>
                </ul>
              </AlertDescription>
            </Alert>

            <DialogFooter>
              <Button 
                type="button" 
                variant="outline" 
                onClick={onClose}
                disabled={isLoading}
                data-testid="button-cancel-archive"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant="destructive"
                disabled={isLoading}
                data-testid="button-confirm-archive"
              >
                {isLoading ? "Archiving..." : `Archive ${labels.team}`}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}