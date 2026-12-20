/**
 * "Add Run" button and dialog: type in one sprint (dash with gate splits, or a 10 yd / 10 m fly) by hand.
 * With eventId the run is saved to the event; otherwise it is a plain (or, for an athlete, personal) measurement.
 */

import { useState } from 'react';
import { Timer } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { RunEntryForm, type RunEntryFormProps } from './RunEntryForm';

interface AddRunProps extends Omit<RunEntryFormProps, 'onSaved' | 'onCancel'> {
  disabled?: boolean;
  variant?: 'default' | 'outline';
}

export function AddRunButton({ disabled, variant = 'outline', ...props }: AddRunProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" variant={variant} size="sm" disabled={disabled} onClick={() => setOpen(true)}>
        <Timer className="mr-2 h-4 w-4" />
        Add Run
      </Button>
      {/* Mounted only while open: each opening starts a fresh run with a new run id */}
      {open && <AddRunDialog {...props} onClose={() => setOpen(false)} />}
    </>
  );
}

function AddRunDialog({ selfEntry, onClose, ...props }: Omit<AddRunProps, 'disabled' | 'variant'> & { onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Add Run</DialogTitle>
          <DialogDescription>
            {selfEntry
              ? 'Your times stay unverified until a coach verifies each one.'
              : 'Enter the final time and any gate splits. Fly times and top speed are worked out for you.'}
          </DialogDescription>
        </DialogHeader>
        <RunEntryForm {...props} selfEntry={selfEntry} onSaved={onClose} onCancel={onClose} />
      </DialogContent>
    </Dialog>
  );
}
