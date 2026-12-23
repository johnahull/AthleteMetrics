/** Edit page: remove a benchmark and save; guards for eval reports and non-writers. */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ReportEdit from "../report-edit";

const auth = { current: {} as any };
vi.mock("@/lib/auth", () => ({ useAuth: () => auth.current }));
const navigate = vi.fn();
vi.mock("wouter", () => ({
  Link: ({ href, children, ...rest }: any) => <a href={href} {...rest}>{children}</a>,
  Redirect: ({ to }: { to: string }) => <div data-testid="redirect" data-to={to} />,
  useParams: () => ({ id: "r1" }),
  useLocation: () => ["/", navigate],
}));

const report = { current: {} as any };
const save = vi.fn();
const reportState = { isError: false };
vi.mock("@/hooks/use-reports", () => ({
  useReport: () => ({ data: report.current, isLoading: false, isFetchedAfterMount: true, ...reportState, refetch: vi.fn() }),
  useUpdateReport: () => ({ mutateAsync: save, isPending: false }),
}));
const ok = (data: unknown) => ({ data, isLoading: false, error: null });
vi.mock("@/lib/metrics-api", () => ({
  useOrganizationMetrics: () => ok([{ metricCode: "FLY10_TIME", customLabel: null, siteMetric: { label: "Fly 10", unit: "s", category: "SPEED" } }]),
}));
vi.mock("@/lib/benchmarks-api", () => ({
  useOrganizationBenchmarks: () =>
    ok([
      { benchmarkId: "s1", benchmarkType: "site", name: "Elite", metricCode: "FLY10_TIME", isEnabled: true },
      { benchmarkId: "s3", benchmarkType: "site", name: "Switched off", metricCode: "FLY10_TIME", isEnabled: false },
    ]),
  // s2 reached the report through a set: not enabled for the org, so only this list names it
  useSiteBenchmarksForOrg: () => ok([{ id: "s3", name: "Switched off", metricCode: "FLY10_TIME" }, { id: "s2", name: "From a set", metricCode: "FLY10_TIME" }, { id: "s9", name: "Unrelated", metricCode: "FLY10_TIME" }]),
}));
vi.mock("@/lib/benchmark-sets-api", () => ({
  useBenchmarkSets: () => ok([{ id: "set-1" }]),
  isBenchmarkSetNotFound: () => false,
  benchmarkSetKeys: { detail: () => ["set"] },
  fetchBenchmarkSet: vi.fn(),
}));
vi.mock("@/components/benchmark-sets/BenchmarkSetCombobox", () => ({
  BenchmarkSetCombobox: ({ onChange }: any) => <button type="button" onClick={() => onChange("set-1")}>stub add set</button>,
}));
vi.mock("@/hooks/use-metric-config", () => ({ useMetricConfig: () => ({ getMetricConfig: () => null }) }));
vi.mock("@/hooks/useContextualLabels", () => ({
  useContextualLabels: () => ({ team: "Team", teams: "Teams", athlete: "Athlete", athletes: "Athletes" }),
}));
vi.mock("@tanstack/react-query", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useQuery: () => ({ data: { sprintFvEnabled: false } }),
  useQueryClient: () => ({ fetchQuery: () => new Promise(() => {}) }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  reportState.isError = false;
  auth.current = { user: { id: "u1", isSiteAdmin: false }, userOrganizations: [{ organizationId: "org-1", role: "coach" }] };
  report.current = {
    id: "r1", organizationId: "org-1", name: "Spring", reportType: "team", coachingInsights: "text",
    config: { timeframe: { type: "preset", preset: "season" }, metrics: ["FLY10_TIME"], benchmarks: { site: ["s1", "s2", "gone"], custom: [] } },
  };
});

describe("ReportEdit", () => {
  it("names set-brought benchmarks and saves without the removed ones", async () => {
    render(<ReportEdit />);
    expect(screen.getByLabelText("From a set")).toBeChecked();
    expect(screen.queryByLabelText("Unrelated")).not.toBeInTheDocument();
    await userEvent.click(screen.getByLabelText("From a set"));
    await userEvent.click(screen.getByRole("button", { name: "Remove unavailable benchmark gone" }));
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ config: expect.objectContaining({ benchmarks: { site: ["s1"], custom: [] } }) }));
    expect(navigate).toHaveBeenCalledWith("/reports/r1");
  });

  it("blocks Save while a benchmark set is still loading", async () => {
    render(<ReportEdit />);
    await userEvent.click(screen.getByRole("button", { name: "stub add set" }));
    expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();
  });

  it("does not list a switched-off benchmark as active", () => {
    report.current.config.benchmarks.site = ["s3"];
    render(<ReportEdit />);
    expect(screen.queryByLabelText("Switched off")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove unavailable benchmark s3" })).toBeInTheDocument();
  });

  it("does not open the form on stale data when the refetch fails", () => {
    reportState.isError = true;
    render(<ReportEdit />);
    expect(screen.getByRole("alert")).toHaveTextContent("Could not load the report");
    expect(screen.queryByRole("button", { name: "Save changes" })).not.toBeInTheDocument();
  });

  it("warns about public links and coaching insights", () => {
    render(<ReportEdit />);
    expect(screen.getByText(/Existing public links keep the old results/)).toBeInTheDocument();
    expect(screen.getByText(/coaching insights were written for the previous settings/i)).toBeInTheDocument();
  });

  it("locks the timeframe of an event report", () => {
    report.current.config.eventId = "e1";
    render(<ReportEdit />);
    expect(screen.getByText(/timeframe cannot be changed/i)).toBeInTheDocument();
  });

  it.each([
    ["an eval report", () => (report.current.reportType = "eval")],
    ["a non-writer", () => (auth.current.userOrganizations = [{ organizationId: "org-1", role: "athlete" }])],
  ])("redirects %s", (_n, arrange) => {
    arrange();
    render(<ReportEdit />);
    expect(screen.getByTestId("redirect")).toHaveAttribute("data-to", "/reports/r1");
  });
});
