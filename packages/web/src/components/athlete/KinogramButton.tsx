import type { ReactNode } from "react";
import { Image as ImageIcon } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { formReviewImageUrl } from "@/lib/athlete-form-reviews-api";

/**
 * Opens a form review's kinogram full-size (AM-FEAT-035). The image comes from the auth-checked route; the dialog closes
 * with Escape and gives focus back to the trigger. Without children the trigger is a small image icon (run rows).
 */
export function KinogramButton({ id, title, updatedAt, className, children }: {
  id: string;
  title: string;
  updatedAt?: string;
  className?: string;
  children?: ReactNode;
}) {
  const label = `Kinogram: ${title}`;
  return (
    <Dialog>
      <DialogTrigger
        aria-label={label}
        title={title}
        className={className ?? "inline-flex h-6 w-6 items-center justify-center rounded text-blue-700 hover:bg-blue-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"}
      >
        {children ?? <ImageIcon className="h-4 w-4" aria-hidden />}
      </DialogTrigger>
      <DialogContent className="max-w-[calc(100vw-1rem)] gap-2 p-3 pt-10 sm:max-w-4xl">
        <DialogTitle className="sr-only">{label}</DialogTitle>
        <DialogDescription className="sr-only">The kinogram image of this form review.</DialogDescription>
        <img src={formReviewImageUrl(id, updatedAt)} alt={label} className="max-h-[80vh] w-full object-contain" />
      </DialogContent>
    </Dialog>
  );
}
