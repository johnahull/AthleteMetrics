/** The Edit button is offered to writers of the report's organization, never on eval reports. */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import ReportView from "../report-view";

const auth = { current: {} as any };
vi.mock("@/lib/auth", () => ({ useAuth: () => auth.current }));
vi.mock("wouter", () => ({ useRoute: () => [true, { id: "r1" }], useLocation: () => ["/", vi.fn()] }));
const report = { current: {} as any };
vi.mock("@/hooks/use-reports", () => ({
  useReport: () => ({ data: report.current, isLoading: false }),
  useGenerateReport: () => ({}),
}));
vi.mock("@/hooks/useBreadcrumbs", () => ({ useBreadcrumbs: () => [] }));
vi.mock("@/components/ui/breadcrumb-navigation", () => ({ BreadcrumbNavigation: () => null }));
vi.mock("@/components/reports/TeamReportView", () => ({ TeamReportView: () => null }));
vi.mock("@/components/reports/IndividualReportView", () => ({ IndividualReportView: () => null }));
vi.mock("@/components/reports/EvalReportView", () => ({ EvalReportView: () => null }));

describe("ReportView Edit button", () => {
  it.each([
    ["coach", "team", true],
    ["coach", "individual", true],
    ["coach", "eval", false],
    ["athlete", "individual", false],
  ])("%s on a %s report: %s", (role, reportType, shown) => {
    auth.current = { user: { id: "u1" }, userOrganizations: [{ organizationId: "org-1", role }] };
    report.current = { id: "r1", organizationId: "org-1", reportType };
    render(<ReportView />);
    expect(screen.queryByRole("button", { name: "Edit report" }) !== null).toBe(shown);
  });
});
