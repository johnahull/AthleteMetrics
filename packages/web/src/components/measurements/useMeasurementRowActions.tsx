import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Edit2, Trash2 } from "lucide-react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { mutations } from "@/lib/api";
import { invalidateMeasurementQueries } from "@/lib/invalidate-measurement-queries";

const editMeasurementSchema = z.object({
  value: z.string().min(1, "Value is required").refine(
    (val) => !isNaN(Number(val)) && Number(val) > 0,
    "Value must be a positive number"
  ),
  date: z.string().min(1, "Date is required"),
  age: z.string().min(1, "Age is required").refine(
    (val) => !isNaN(Number(val)) && Number(val) >= 10 && Number(val) <= 25,
    "Age must be between 10 and 25"
  ),
  notes: z.string().optional(),
});

/** Edit and delete of one result in a staff measurement list: the two row buttons, and the dialogs to render once. */
export function useMeasurementRowActions() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [editingMeasurement, setEditingMeasurement] = useState<any>(null);
  const [showEditDialog, setShowEditDialog] = useState(false);
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);

  const editForm = useForm<z.infer<typeof editMeasurementSchema>>({
    resolver: zodResolver(editMeasurementSchema),
    defaultValues: {
      value: "",
      date: "",
      age: "",
      notes: "",
    },
  });

  const updateMeasurementMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: any }) => mutations.updateMeasurement(id, data),
    onSuccess: () => {
      invalidateMeasurementQueries(queryClient);
      toast({ title: "Success", description: "Measurement updated successfully" });
      setShowEditDialog(false);
      setEditingMeasurement(null);
    },
    onError: (error: any) => {
      toast({
        title: "Error",
        description: error.message || "Failed to update measurement",
        variant: "destructive"
      });
    },
  });

  const deleteMeasurementMutation = useMutation({
    mutationFn: mutations.deleteMeasurement,
    onSuccess: () => {
      invalidateMeasurementQueries(queryClient);
      toast({ title: "Success", description: "Measurement deleted successfully" });
      setDeleteConfirmId(null);
    },
    onError: (error: any) => {
      toast({
        title: "Error",
        description: error.message || "Failed to delete measurement",
        variant: "destructive"
      });
      setDeleteConfirmId(null);
    },
  });

  const handleEditMeasurement = (measurement: any) => {
    setEditingMeasurement(measurement);
    editForm.reset({
      value: measurement.value.toString(),
      date: measurement.date,
      age: measurement.age.toString(),
      notes: measurement.notes || "",
    });
    setShowEditDialog(true);
  };

  const confirmDelete = () => {
    if (deleteConfirmId) {
      deleteMeasurementMutation.mutate(deleteConfirmId);
    }
  };

  const onEditSubmit = (values: z.infer<typeof editMeasurementSchema>) => {
    if (!editingMeasurement) return;

    const updateData = {
      value: parseFloat(values.value),
      date: values.date,
      age: parseInt(values.age),
      notes: values.notes || null,
    };

    updateMeasurementMutation.mutate({
      id: editingMeasurement.id,
      data: updateData
    });
  };

  const rowActions = (measurement: any) => (
    <>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => handleEditMeasurement(measurement)}
        data-testid={`button-edit-measurement-${measurement.id}`}
        aria-label="Edit measurement"
      >
        <Edit2 className="h-4 w-4" />
      </Button>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => setDeleteConfirmId(measurement.id)}
        data-testid={`button-delete-measurement-${measurement.id}`}
        aria-label="Delete measurement"
      >
        <Trash2 className="h-4 w-4 text-red-500" />
      </Button>
    </>
  );

  const dialogs = (
    <>
      {/* Edit Measurement Dialog */}
      <Dialog open={showEditDialog} onOpenChange={setShowEditDialog}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Edit Measurement</DialogTitle>
          </DialogHeader>
          <Form {...editForm}>
            <form onSubmit={editForm.handleSubmit(onEditSubmit)} className="space-y-4">
              <FormField
                control={editForm.control}
                name="value"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Value</FormLabel>
                    <FormControl>
                      <Input
                        placeholder="Enter measurement value"
                        {...field}
                        data-testid="input-edit-value"
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={editForm.control}
                name="date"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Date</FormLabel>
                    <FormControl>
                      <Input
                        type="date"
                        min="1970-01-01"
                        {...field}
                        data-testid="input-edit-date"
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={editForm.control}
                name="age"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Age</FormLabel>
                    <FormControl>
                      <Input
                        type="number"
                        placeholder="Age at time of measurement"
                        {...field}
                        data-testid="input-edit-age"
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={editForm.control}
                name="notes"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Notes</FormLabel>
                    <FormControl>
                      <Input
                        placeholder="Optional notes"
                        {...field}
                        data-testid="input-edit-notes"
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <div className="flex justify-end gap-x-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setShowEditDialog(false)}
                  data-testid="button-cancel-edit"
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  disabled={updateMeasurementMutation.isPending}
                  data-testid="button-save-edit"
                >
                  {updateMeasurementMutation.isPending ? "Saving..." : "Save Changes"}
                </Button>
              </div>
            </form>
          </Form>
        </DialogContent>
      </Dialog>

      {/* Delete Confirmation Dialog */}
      <AlertDialog open={!!deleteConfirmId} onOpenChange={() => setDeleteConfirmId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Measurement</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to delete this measurement? This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-cancel-delete">Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={confirmDelete}
              className="bg-red-600 hover:bg-red-700"
              disabled={deleteMeasurementMutation.isPending}
              data-testid="button-confirm-delete"
            >
              {deleteMeasurementMutation.isPending ? "Deleting..." : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );

  return { rowActions, dialogs };
}
