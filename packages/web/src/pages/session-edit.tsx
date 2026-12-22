import { Link, Redirect, useLocation, useParams } from "wouter";
import { ArrowLeft } from "lucide-react";
import { SessionForm } from "@/components/sessions/SessionForm";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { useTemplateOrganizationId } from "@/hooks/use-template-organization";
import { useAuth } from "@/lib/auth";
import { canManageEvent } from "@/lib/event-permissions";
import { useSession } from "@/lib/training-sessions-api";

/** New session, or edit one date (AM-FEAT-038) */
export default function SessionEdit() {
  const { id } = useParams<{ id?: string }>();
  const [, navigate] = useLocation();
  const { user, userOrganizations } = useAuth();
  const { data: session, isError } = useSession(id);
  const chosenOrganizationId = useTemplateOrganizationId();
  const organizationId = id ? session?.organizationId : chosenOrganizationId;

  if (organizationId && !canManageEvent(user, userOrganizations, { organizationId })) return <Redirect to="/" />;
  const locked = session?.status === "cancelled" ? "This session is cancelled." : session?.ended && "This session has ended, so its details are locked.";

  return (
    <div className="mx-auto max-w-2xl p-4 sm:p-6">
      <Link href={session ? `/sessions?week=${session.sessionDate}` : "/sessions"} className="inline-flex min-h-10 items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        Back to sessions
      </Link>
      <h1 className="mb-6 mt-2 text-2xl font-semibold text-gray-900">{id ? "Edit session" : "New session"}</h1>
      {isError ? (
        <Alert variant="destructive"><AlertDescription>This session could not be loaded. It may have been deleted.</AlertDescription></Alert>
      ) : locked ? (
        <Alert><AlertDescription>{locked}</AlertDescription></Alert>
      ) : organizationId ? (
        <SessionForm key={session?.id} organizationId={organizationId} session={session} onSaved={(saved) => navigate(`/sessions?week=${saved.sessionDate}`)} />
      ) : (
        <p role="status" className="text-muted-foreground">{id ? "Loading session..." : "Please select an organization to manage sessions."}</p>
      )}
    </div>
  );
}
