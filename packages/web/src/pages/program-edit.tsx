import { Link, Redirect, useLocation, useParams } from "wouter";
import { ArrowLeft } from "lucide-react";
import { ProgramForm } from "@/components/sessions/ProgramForm";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { useTemplateOrganizationId } from "@/hooks/use-template-organization";
import { useAuth } from "@/lib/auth";
import { canManageEvent } from "@/lib/event-permissions";
import { useProgram } from "@/lib/training-programs-api";

/** New program, or edit one (AM-FEAT-038) */
export default function ProgramEdit() {
  const { id } = useParams<{ id?: string }>();
  const [, navigate] = useLocation();
  const { user, userOrganizations } = useAuth();
  const { data: program, isError } = useProgram(id);
  const chosenOrganizationId = useTemplateOrganizationId();
  const organizationId = id ? program?.organizationId : chosenOrganizationId;

  if (organizationId && !canManageEvent(user, userOrganizations, { organizationId })) return <Redirect to="/" />;

  return (
    <div className="mx-auto max-w-2xl p-4 sm:p-6">
      <Link href={id ? `/programs/${id}` : "/programs"} className="inline-flex min-h-10 items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        {id ? "Back to the program" : "Back to programs"}
      </Link>
      <h1 className="mb-6 mt-2 text-2xl font-semibold text-gray-900">{id ? "Edit program" : "New program"}</h1>
      {isError ? (
        <Alert variant="destructive"><AlertDescription>This program could not be loaded. It may have been deleted.</AlertDescription></Alert>
      ) : organizationId ? (
        <ProgramForm key={program?.id} organizationId={organizationId} program={program} onSaved={(saved) => navigate(`/programs/${saved.id}`)} />
      ) : (
        <p role="status" className="text-muted-foreground">{id ? "Loading program..." : "Please select an organization to manage programs."}</p>
      )}
    </div>
  );
}
