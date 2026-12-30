import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { AlertCircle } from "lucide-react";
import type { BenchmarkScope } from "./benchmark-scope";

interface BenchmarkDeleteDialogProps {
  scope: BenchmarkScope["scope"];
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  benchmarkName: string;
  isDeleting?: boolean;
}

export function BenchmarkDeleteDialog({
  scope,
  open,
  onClose,
  onConfirm,
  benchmarkName,
  isDeleting = false,
}: BenchmarkDeleteDialogProps) {
  const isSite = scope === "site";
  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent>
        <DialogHeader>
          <div className="flex items-center gap-2">
            <AlertCircle className="h-5 w-5 text-destructive" />
            <DialogTitle>Delete {isSite ? "Benchmark" : "Custom Benchmark"}</DialogTitle>
          </div>
          <DialogDescription>
            Are you sure you want to delete <strong>"{benchmarkName}"</strong>?
          </DialogDescription>
        </DialogHeader>

        <div className="py-4">
          <p className="text-sm text-muted-foreground">
            This action cannot be undone. Deleting this {isSite ? "benchmark" : "custom benchmark"} will:
          </p>
          <ul className="list-disc list-inside mt-2 space-y-1 text-sm text-muted-foreground">
            <li>Remove it from {isSite ? "all organizations" : "your organization"}</li>
            <li>Delete all enablement records</li>
            <li>Remove it from athlete benchmark status reports</li>
          </ul>
          {!isSite && (
            <p className="text-sm text-muted-foreground mt-3 font-medium">
              Note: This only affects your organization. Other organizations will not be impacted.
            </p>
          )}
        </div>

        <DialogFooter>
          <Button
            variant="outline"
            onClick={onClose}
            disabled={isDeleting}
          >
            Cancel
          </Button>
          <Button
            variant="destructive"
            onClick={onConfirm}
            disabled={isDeleting}
          >
            {isDeleting ? "Deleting..." : "Delete Benchmark"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
