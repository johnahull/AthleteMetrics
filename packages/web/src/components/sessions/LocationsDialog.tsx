import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { MapPin } from "lucide-react";
import { SESSION_URL_MAX } from "@shared/session-settings";
import { SESSION_ADDRESS_MAX, SESSION_AREA_MAX, sessionLocationSchema, type SessionLocationInput, type SessionLocationView } from "@shared/training-sessions";
import { Button } from "@/components/ui/button";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { locationName } from "@/lib/session-format";
import { useRetireLocation, useSaveLocation, useSessionLocations } from "@/lib/training-sessions-api";
import { MapLink } from "./MapLink";

const EMPTY: SessionLocationInput = { publicArea: "", address: "", mapUrl: "" };

/** Add, edit and retire saved locations (AM-FEAT-038, M12). */
export function LocationsDialog({ organizationId, onAdded }: { organizationId: string; onAdded?: (location: SessionLocationView) => void }) {
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<SessionLocationView | null>(null);
  const { data: locations, isError } = useSessionLocations(organizationId);
  const save = useSaveLocation(organizationId);
  const retire = useRetireLocation();
  const { confirm, ConfirmationComponent } = useConfirmation();
  const form = useForm<SessionLocationInput>({ resolver: zodResolver(sessionLocationSchema), defaultValues: EMPTY });

  const edit = (location: SessionLocationView | null) => {
    setEditing(location);
    form.reset(location ? { publicArea: location.publicArea, address: location.address, mapUrl: location.mapUrl } : EMPTY);
  };
  const failed = (title: string, error: unknown) => toast({ title, description: (error as Error).message, variant: "destructive" });

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      const saved = await save.mutateAsync({ ...values, id: editing?.id });
      edit(null);
      if (!editing && onAdded) {
        onAdded(saved);
        setOpen(false);
      }
    } catch (error) {
      failed("Location not saved", error);
    }
  });

  const askRetire = (location: SessionLocationView) => confirm({
    title: `Retire ${locationName(location)}?`,
    description: "New sessions cannot use it. Sessions that already have it keep it. This cannot be undone.",
    confirmText: "Retire",
    cancelText: "Keep it",
    onConfirm: () => {
      if (editing?.id === location.id) edit(null);
      retire.mutateAsync(location.id).catch((error) => failed("Location not retired", error));
    },
  });

  return (
    <Dialog open={open} onOpenChange={(next) => { setOpen(next); edit(null); }}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline"><MapPin className="mr-2 h-4 w-4" aria-hidden="true" />Manage locations</Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Locations</DialogTitle>
          <DialogDescription>A change shows on every session at that location, past ones too. For a new place, add a location.</DialogDescription>
        </DialogHeader>

        {isError && <p role="alert" className="text-sm text-destructive">The locations could not be loaded. Close this and try again.</p>}
        <ul className="divide-y">
          {locations?.map((location) => {
            const name = locationName(location);
            return (
              <li key={location.id} className="flex items-center justify-between gap-2 py-2">
                <div className="min-w-0 break-words text-sm">
                  <p className="font-medium">{location.publicArea}<MapLink area={location.publicArea} url={location.mapUrl} /></p>
                  {location.address && <p className="text-muted-foreground">{location.address}</p>}
                </div>
                <div className="flex shrink-0 gap-1">
                  <Button type="button" variant="ghost" aria-label={`Edit ${name}`} onClick={() => edit(location)}>Edit</Button>
                  <Button type="button" variant="ghost" aria-label={`Retire ${name}`} onClick={() => askRetire(location)}>Retire</Button>
                </div>
              </li>
            );
          })}
        </ul>

        <Form {...form}>
          {/* React passes a submit on to the form this dialog is opened from */}
          <form onSubmit={(e) => { e.stopPropagation(); return onSubmit(e); }} noValidate className="space-y-4 border-t pt-4">
            <p className="font-medium">{editing ? "Edit location" : "New location"}</p>
            <FormField control={form.control} name="publicArea" render={({ field }) => (
              <FormItem>
                <FormLabel>Public area</FormLabel>
                <FormControl><Input {...field} maxLength={SESSION_AREA_MAX} /></FormControl>
                <FormDescription>Everyone can see this. Use a city, nothing more exact.</FormDescription>
                <FormMessage />
              </FormItem>
            )} />
            <FormField control={form.control} name="address" render={({ field }) => (
              <FormItem>
                <FormLabel>Address</FormLabel>
                <FormControl><Input {...field} value={field.value ?? ""} maxLength={SESSION_ADDRESS_MAX} /></FormControl>
                <FormDescription>Families see this only after booking. Not needed with a map link.</FormDescription>
                <FormMessage />
              </FormItem>
            )} />
            <FormField control={form.control} name="mapUrl" render={({ field }) => (
              <FormItem>
                <FormLabel>Map link</FormLabel>
                <FormControl><Input {...field} value={field.value ?? ""} type="url" placeholder="https://" maxLength={SESSION_URL_MAX} /></FormControl>
                <FormDescription>From Google Maps or Apple Maps, with Share. Families see this only after booking.</FormDescription>
                <FormMessage />
              </FormItem>
            )} />
            <div className="flex gap-2">
              <Button type="submit" disabled={save.isPending}>{editing ? "Save location" : "Add location"}</Button>
              {editing && <Button type="button" variant="outline" onClick={() => edit(null)}>Stop editing</Button>}
            </div>
          </form>
        </Form>
        {ConfirmationComponent}
      </DialogContent>
    </Dialog>
  );
}
