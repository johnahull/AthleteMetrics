import { useRoute } from "wouter";
import { useReport, useGenerateReport } from "@/hooks/use-reports";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { TeamReportView } from "@/components/reports/TeamReportView";
import { IndividualReportView } from "@/components/reports/IndividualReportView";
import { EvalReportView } from "@/components/reports/EvalReportView";
import { Button } from "@/components/ui/button";
import { ArrowLeft, Pencil } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { canManageEvent } from "@/lib/event-permissions";
import { useLocation } from "wouter";
import { BreadcrumbNavigation } from "@/components/ui/breadcrumb-navigation";
import { useBreadcrumbs } from "@/hooks/useBreadcrumbs";

export default function ReportView() {
  const [, params] = useRoute("/reports/:id");
  const [, setLocation] = useLocation();
  const reportId = params?.id || "";

  const { data: report, isLoading, error } = useReport(reportId);
  const generateReport = useGenerateReport(reportId);
  const { user, userOrganizations } = useAuth();

  // Generate breadcrumbs - use report name if available
  const breadcrumbs = useBreadcrumbs('report', {
    name: report?.name || report?.reportType
  });

  if (isLoading) {
    return (
      <div className="container mx-auto py-8">
        <div className="flex justify-center">
          <LoadingSpinner />
        </div>
      </div>
    );
  }

  if (error || !report) {
    return (
      <div className="container mx-auto py-8">
        <Card>
          <CardHeader>
            <CardTitle>Error</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-destructive">Failed to load report. Please try again.</p>
            <Button
              variant="outline"
              className="mt-4"
              onClick={() => setLocation("/reports")}
            >
              <ArrowLeft className="h-4 w-4 mr-2" />
              Back to Reports
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="container mx-auto py-8">
      {/* Breadcrumb Navigation */}
      <BreadcrumbNavigation items={breadcrumbs} />

      <div className="mb-4 flex items-center justify-between gap-2">
        <Button variant="ghost" onClick={() => setLocation("/reports")}>
          <ArrowLeft className="h-4 w-4 mr-2" />
          Back to Reports
        </Button>
        {/* canManageEvent: same rule as report writes (site admin, or coach / org admin of this organization) */}
        {report.reportType !== "eval" && canManageEvent(user, userOrganizations, report) && (
          <Button variant="outline" onClick={() => setLocation(`/reports/${report.id}/edit`)}>
            <Pencil className="h-4 w-4 mr-2" />
            Edit report
          </Button>
        )}
      </div>

      {report.reportType === "team" ? (
        <TeamReportView report={report} />
      ) : report.reportType === "eval" ? (
        <EvalReportView report={report} />
      ) : (
        <IndividualReportView report={report} />
      )}
    </div>
  );
}
