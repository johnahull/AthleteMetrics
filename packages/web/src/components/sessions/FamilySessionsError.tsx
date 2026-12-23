import { Link } from "wouter";
import { Alert, AlertDescription } from "@/components/ui/alert";
import type { ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";

/** Why the family's session pages show nothing */
export function FamilySessionsError({ error }: { error: Error }) {
  const { user } = useAuth();
  if ((error as ApiError).status !== 404) {
    return <Alert variant="destructive"><AlertDescription>The sessions could not be loaded. Reload the page to try again.</AlertDescription></Alert>;
  }
  return (
    <Alert>
      <AlertDescription>
        Sessions are not available for your account.
        {(user?.role === "parent" || user?.hasLinkedChildren) && (
          <> Check in <Link href="/parent-dashboard" className="font-medium underline underline-offset-4">My Children</Link> that your child is linked and your email address is verified.</>
        )}
      </AlertDescription>
    </Alert>
  );
}
