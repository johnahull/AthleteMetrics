import { Building2 } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';

/** Shown to an athlete of several organizations who has not chosen one in the menu (OrgSwitcher) */
export function ChooseOrganizationHint({ toSee }: { toSee: string }) {
  return (
    <Alert>
      <Building2 className="h-4 w-4" aria-hidden="true" />
      <AlertDescription>Choose an organization in the menu to see {toSee}.</AlertDescription>
    </Alert>
  );
}
