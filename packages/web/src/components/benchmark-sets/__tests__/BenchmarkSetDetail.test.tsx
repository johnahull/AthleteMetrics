import React from "react";
import { beforeEach, describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  siteSet: vi.fn(),
  orgSet: vi.fn(),
  siteBenchmarks: vi.fn(),
  orgBenchmarks: vi.fn(),
  siteAdd: vi.fn(),
  orgAdd: vi.fn(),
  navigate: vi.fn(),
  toast: vi.fn(),
  mutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock("@/lib/benchmark-sets-api", () => ({
  useSiteBenchmarkSet: mocks.siteSet,
  useBenchmarkSet: mocks.orgSet,
  useAddBenchmarkToSiteSet: () => ({ mutateAsync: mocks.siteAdd, isPending: false }),
  useAddBenchmarkToSet: () => ({ mutateAsync: mocks.orgAdd, isPending: false }),
  useRemoveBenchmarkFromSiteSet: mocks.mutation,
  useRemoveBenchmarkFromSet: mocks.mutation,
  useReorderSiteBenchmarkSetItems: mocks.mutation,
  useReorderBenchmarkSetItems: mocks.mutation,
  useDeleteSiteBenchmarkSet: mocks.mutation,
  useDeleteBenchmarkSet: mocks.mutation,
  useUpdateSiteBenchmarkSet: mocks.mutation,
  useUpdateBenchmarkSet: mocks.mutation,
}));
vi.mock("@/lib/benchmarks-api", () => ({
  useSiteBenchmarks: mocks.siteBenchmarks,
  useOrganizationBenchmarks: mocks.orgBenchmarks,
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock("@/hooks/use-metric-config", () => ({ useMetricConfig: () => ({ getMetricConfig: () => null }) }));
vi.mock("wouter", () => ({ useLocation: () => ["/", mocks.navigate] }));
vi.mock("../BenchmarkSetForm", () => ({ BenchmarkSetForm: () => null }));

import { BenchmarkSetDetail } from "../BenchmarkSetDetail";

const query = (data: unknown) => ({ data, isLoading: false, error: null, refetch: vi.fn() });
const set = (organizationId: string | null) => ({
  id: "set1",
  name: "Varsity",
  organizationId,
  isActive: true,
  items: [{ id: "i1", benchmarkId: "b1", benchmarkType: "site", displayOrder: 0, benchmark: { name: "In set" } }],
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.siteSet.mockReturnValue(query(set(null)));
  mocks.orgSet.mockReturnValue(query(set("org1")));
  mocks.siteBenchmarks.mockReturnValue({
    data: [
      { id: "b1", name: "In set", metricCode: "DASH_40YD" },
      { id: "b2", name: "Site dash", metricCode: "DASH_40YD", benchmarkValue: "4.500", comparisonOperator: "lte" },
    ],
  });
  mocks.orgBenchmarks.mockReturnValue({
    data: [
      { id: "row1", benchmarkId: "b1", benchmarkType: "site", name: "In set", metricCode: "DASH_40YD" },
      { id: "row2", benchmarkId: "c1", benchmarkType: "custom", name: "Raw", customName: "Our dash", metricCode: "DASH_40YD" },
    ],
  });
});

const addFirst = (label: string) => {
  fireEvent.click(screen.getByRole("button", { name: "Add Benchmark" }));
  fireEvent.click(screen.getByLabelText(new RegExp(label)));
  fireEvent.click(screen.getByRole("button", { name: "Add (1)" }));
};

describe("BenchmarkSetDetail", () => {
  it("site scope: edits a site set and adds site benchmarks only", async () => {
    render(<BenchmarkSetDetail scope="site" setId="set1" />);
    expect(mocks.siteSet).toHaveBeenLastCalledWith("set1");
    expect(mocks.siteBenchmarks).toHaveBeenLastCalledWith(false, true);
    expect(screen.getByRole("button", { name: "Delete Set" })).toBeInTheDocument();
    expect(screen.getByText("Site-Level")).toBeInTheDocument();

    addFirst("Site dash");
    await waitFor(() => expect(mocks.siteAdd).toHaveBeenCalledWith({ benchmarkId: "b2", benchmarkType: "site" }));
    expect(mocks.orgAdd).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Back to Benchmarks" }));
    expect(mocks.navigate).toHaveBeenCalledWith("/benchmarks");
  });

  it("site scope: names the benchmarks that could not be added", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.siteAdd.mockRejectedValue(new Error("nope"));
    render(<BenchmarkSetDetail scope="site" setId="set1" />);
    addFirst("Site dash");
    await waitFor(() =>
      expect(mocks.toast).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Failed to Add Benchmarks", description: "Failed: Site dash" }),
      ),
    );
  });

  it("organization scope: adds an enabled benchmark by its benchmark id and type", async () => {
    render(<BenchmarkSetDetail scope="organization" organizationId="org1" setId="set1" />);
    expect(mocks.siteSet).toHaveBeenLastCalledWith("");
    expect(mocks.siteBenchmarks).toHaveBeenLastCalledWith(false, false);
    addFirst("Our dash");
    await waitFor(() => expect(mocks.orgAdd).toHaveBeenCalledWith({ benchmarkId: "c1", benchmarkType: "custom" }));
    expect(mocks.siteAdd).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Back to Benchmark Sets" }));
    expect(mocks.navigate).toHaveBeenCalledWith("/organizations/org1/benchmark-sets");
  });

  it("organization scope: a site set is read-only", () => {
    mocks.orgSet.mockReturnValue(query(set(null)));
    render(<BenchmarkSetDetail scope="organization" organizationId="org1" setId="set1" />);
    expect(screen.getByText(/editing is not available/)).toBeInTheDocument();
    for (const name of ["Edit Set", "Delete Set", "Add Benchmark", "Move up", "Remove benchmark"]) {
      expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    }
    expect(screen.queryByLabelText("Active")).not.toBeInTheDocument();
  });
});
