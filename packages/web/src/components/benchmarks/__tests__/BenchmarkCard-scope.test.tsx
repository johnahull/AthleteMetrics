import React from "react";
import { beforeEach, describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({ siteDelete: vi.fn(), customDelete: vi.fn(), toggle: vi.fn() }));

vi.mock("@/lib/benchmarks-api", () => ({
  useToggleSiteBenchmarkStatus: () => ({ mutateAsync: mocks.toggle, isPending: false }),
  useDeleteSiteBenchmark: () => ({ mutateAsync: mocks.siteDelete, isPending: false }),
  useDeleteCustomBenchmark: () => ({ mutateAsync: mocks.customDelete, isPending: false }),
}));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/hooks/use-metric-labels", () => ({ useMetricLabels: () => ({ getLabel: (c: string) => c }) }));
vi.mock("@/hooks/use-metric-config", () => ({ useMetricConfig: () => ({ getMetricConfig: () => null }) }));

import { BenchmarkCard } from "../BenchmarkCard";

const benchmark = (extra = {}) =>
  ({ id: "b1", name: "Dash", metricCode: "DASH_40YD", benchmarkValue: "4.5", comparisonOperator: "lte", isActive: true, ...extra }) as any;

beforeEach(() => vi.clearAllMocks());

describe("BenchmarkCard scope", () => {
  it("site: toggles the status and deletes the site benchmark", async () => {
    render(<BenchmarkCard scope="site" benchmark={benchmark({ isSystemDefault: false })} onEdit={vi.fn()} />);
    expect(screen.queryByText("Custom")).not.toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Active"));
    await waitFor(() => expect(mocks.toggle).toHaveBeenCalledWith({ id: "b1", isActive: false }));

    fireEvent.click(screen.getByTestId("delete-benchmark-button"));
    expect(screen.getByText("Remove it from all organizations")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Delete Benchmark" }));
    await waitFor(() => expect(mocks.siteDelete).toHaveBeenCalledWith("b1"));
    expect(mocks.customDelete).not.toHaveBeenCalled();
  });

  it("site: a system default cannot be deleted", () => {
    render(<BenchmarkCard scope="site" benchmark={benchmark({ isSystemDefault: true })} onEdit={vi.fn()} />);
    expect(screen.getByText("System Default")).toBeInTheDocument();
    expect(screen.getByTestId("delete-benchmark-button")).toBeDisabled();
  });

  it("organization: has no status toggle and deletes within the organization", async () => {
    const onEdit = vi.fn();
    render(<BenchmarkCard scope="organization" organizationId="org1" benchmark={benchmark()} onEdit={onEdit} />);
    expect(screen.getByText("Custom")).toBeInTheDocument();
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
    const [edit, del] = screen.getAllByRole("button");
    fireEvent.click(edit);
    expect(onEdit).toHaveBeenCalledWith(expect.objectContaining({ id: "b1" }));
    fireEvent.click(del);
    expect(screen.getByText("Remove it from your organization")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Delete Benchmark" }));
    await waitFor(() => expect(mocks.customDelete).toHaveBeenCalledWith({ organizationId: "org1", benchmarkId: "b1" }));
    expect(mocks.siteDelete).not.toHaveBeenCalled();
  });
});
