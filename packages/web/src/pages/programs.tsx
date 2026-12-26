import { Link, Redirect } from "wouter";
import { ArrowLeft, Plus } from "lucide-react";
import type { ProgramView } from "@shared/training-programs";
import { ProgramBadges, WeeklyTimes } from "@/components/sessions/program-parts";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useTemplateOrganizationId } from "@/hooks/use-template-organization";
import type { ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { canManageEvent } from "@/lib/event-permissions";
import { usePrograms } from "@/lib/training-programs-api";

function ProgramCard({ program: p }: { program: ProgramView }) {
  return (
    <li className="space-y-2 rounded-lg border bg-white p-4">
      <p className="break-words font-medium"><Link href={`/programs/${p.id}`} className="underline underline-offset-4">{p.name}</Link></p>
      <p className="text-sm">{p.weeks} {p.weeks === 1 ? "week" : "weeks"} · {p.enrolledCount} enrolled</p>
      <WeeklyTimes program={p} />
      <ProgramBadges program={p} />
    </li>
  );
}

/** The programs of the organization, retired ones last (AM-FEAT-038) */
export default function Programs() {
  const { user, userOrganizations } = useAuth();
  const organizationId = useTemplateOrganizationId();
  const allowed = canManageEvent(user, userOrganizations, { organizationId });
  const { data, error } = usePrograms(allowed ? organizationId : null);

  if (!organizationId) return <p className="p-4 sm:p-6">Please select an organization to manage programs.</p>;
  if (!allowed) return <Redirect to="/" />;
  const off = (error as ApiError | null)?.status === 404;
  const programs = data && [...data.filter((p) => p.status !== "retired"), ...data.filter((p) => p.status === "retired")];

  return (
    <div className="mx-auto max-w-3xl p-4 sm:p-6">
      <Link href="/sessions" className="inline-flex min-h-10 items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        Back to sessions
      </Link>
      <div className="mb-4 mt-2 flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold text-gray-900">Programs</h1>
        {!error && <Button asChild><Link href="/programs/new"><Plus className="mr-2 h-4 w-4" aria-hidden="true" />New program</Link></Button>}
      </div>
      {error ? (
        <Alert variant={off ? "default" : "destructive"}>
          <AlertDescription>
            {off ? "Sessions is off for this organization. An organization admin can turn it on in Settings." : "The programs could not be loaded. Reload the page to try again."}
          </AlertDescription>
        </Alert>
      ) : !programs ? <p role="status" className="text-muted-foreground">Loading programs...</p>
        : programs.length === 0 ? <p className="rounded-lg border border-dashed p-8 text-center text-muted-foreground">No programs yet. A program is a block of weeks you enroll athletes in once.</p>
        : <ul className="space-y-2">{programs.map((p) => <ProgramCard key={p.id} program={p} />)}</ul>}
    </div>
  );
}
