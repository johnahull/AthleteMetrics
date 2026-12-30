import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  create: vi.fn(), update: vi.fn(), siteCreate: vi.fn(), siteUpdate: vi.fn(), toast: vi.fn(),
  tierGroups: [] as unknown[] | undefined,
}));

vi.mock("@tanstack/react-query", () => ({
  useQuery: ({ queryKey }: any) => ({
    data: queryKey[0] === "/api/site-benchmarks/tier-groups"
      ? mocks.tierGroups
      : [{ code: "DASH_40YD", label: "40 Yard Dash" }],
  }),
}));
vi.mock("@/lib/benchmarks-api", () => ({
  useCreateCustomBenchmark: () => ({ mutateAsync: mocks.create, isPending: false }),
  useUpdateCustomBenchmark: () => ({ mutateAsync: mocks.update, isPending: false }),
  useCreateSiteBenchmark: () => ({ mutateAsync: mocks.siteCreate, isPending: false }),
  useUpdateSiteBenchmark: () => ({ mutateAsync: mocks.siteUpdate, isPending: false }),
}));
vi.mock("@/lib/sports-api", () => ({
  useSports: () => ({ data: [] }),
  usePositions: () => ({ data: [] }),
}));
vi.mock("@/hooks/useContextualLabels", () => ({ useContextualLabels: () => ({ team: "Team" }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mocks.toast }) }));
// Radix Select cannot be driven in happy-dom: stand in a native select
vi.mock("@/components/ui/select", () => ({
  Select: ({ value, onValueChange, children }: any) => (
    <select value={value} onChange={(e) => onValueChange(e.target.value)}>
      <option value="" />
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: any) => <>{children}</>,
  SelectItem: ({ value, children }: any) => <option value={value}>{children}</option>,
}));

import { BenchmarkForm } from "../BenchmarkForm";

const org = { scope: "organization", organizationId: "org1" } as const;
const site = { scope: "site" } as const;

function fillRange(min: string, max: string, scopeProps: typeof org | typeof site = org) {
  render(<BenchmarkForm {...scopeProps} open onClose={vi.fn()} benchmark={null} />);
  const [metric, type] = screen.getAllByRole("combobox");
  fireEvent.change(metric, { target: { value: "DASH_40YD" } });
  fireEvent.change(screen.getByLabelText("Benchmark Name *"), { target: { value: "Window" } });
  fireEvent.change(type, { target: { value: "range" } });
  fireEvent.change(screen.getByLabelText("Minimum Value *"), { target: { value: min } });
  fireEvent.change(screen.getByLabelText("Maximum Value *"), { target: { value: max } });
  // submit the form itself: happy-dom misjudges float `step` and would block a button click
  fireEvent.submit(screen.getByRole("button", { name: "Create Benchmark" }).closest("form")!);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.tierGroups = [];
});

describe("BenchmarkForm", () => {
  it("organization: saves a new range benchmark without a single target value", async () => {
    fillRange("4.2", "4.5");

    await waitFor(() => expect(mocks.create).toHaveBeenCalled());
    const { data } = mocks.create.mock.calls[0][0];
    expect(data).toMatchObject({ comparisonOperator: "range", minValue: 4.2, maxValue: 4.5 });
    expect(data.benchmarkValue).toBeUndefined();
  });

  it.each([org, site])("$scope: drops a target value typed before switching to a range", async (scopeProps) => {
    render(<BenchmarkForm {...scopeProps} open onClose={vi.fn()} benchmark={null} />);
    const [metric, type] = screen.getAllByRole("combobox");
    fireEvent.change(metric, { target: { value: "DASH_40YD" } });
    fireEvent.change(screen.getByLabelText("Benchmark Name *"), { target: { value: "Window" } });
    fireEvent.change(screen.getByLabelText(/Target Value/), { target: { value: "5" } });
    fireEvent.change(type, { target: { value: "range" } });
    fireEvent.change(screen.getByLabelText("Minimum Value *"), { target: { value: "4" } });
    fireEvent.change(screen.getByLabelText("Maximum Value *"), { target: { value: "5" } });
    fireEvent.submit(screen.getByRole("button", { name: "Create Benchmark" }).closest("form")!);

    const create = scopeProps.scope === "site" ? mocks.siteCreate : mocks.create;
    await waitFor(() => expect(create).toHaveBeenCalled());
    const [payload] = create.mock.calls[0];
    const data = scopeProps.scope === "site" ? payload : payload.data;
    expect(data).toMatchObject({ minValue: 4, maxValue: 5 });
    expect(data.benchmarkValue).toBeUndefined();
  });

  it("shows a toast when validation fails", async () => {
    fillRange("4.5", "4.2");

    await waitFor(() =>
      expect(mocks.toast).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Validation Error",
          description: "minValue must be less than maxValue for range benchmarks",
        }),
      ),
    );
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("shows the tier and organization type fields in the site scope only", () => {
    const { unmount } = render(<BenchmarkForm {...site} open onClose={vi.fn()} benchmark={null} />);
    fireEvent.change(screen.getAllByRole("combobox")[1], { target: { value: "range" } });
    expect(screen.getByText("Performance Tier")).toBeInTheDocument();
    expect(screen.getByText("Applicable to Organization Types")).toBeInTheDocument();
    unmount();

    render(<BenchmarkForm {...org} open onClose={vi.fn()} benchmark={null} />);
    fireEvent.change(screen.getAllByRole("combobox")[1], { target: { value: "range" } });
    expect(screen.queryByText("Performance Tier")).not.toBeInTheDocument();
    expect(screen.queryByText("Applicable to Organization Types")).not.toBeInTheDocument();
  });

  const tiered = {
    id: "b1", metricCode: "DASH_40YD", name: "Elite", comparisonOperator: "range", minValue: "4.200", maxValue: "4.500",
    tierGroupId: "3f2b8a52-6f0e-4d0b-9a57-0d8c7b1b2c11", tierOrder: 1, tierName: "Elite", tierColor: "gold", isActive: true,
  } as any;

  it("organization: editing a tiered benchmark does not send its tier fields", async () => {
    render(<BenchmarkForm {...org} open onClose={vi.fn()} benchmark={tiered} />);
    fireEvent.submit(screen.getByRole("button", { name: "Update Benchmark" }).closest("form")!);
    await waitFor(() => expect(mocks.update).toHaveBeenCalled());
    const [{ organizationId, benchmarkId, data }] = mocks.update.mock.calls[0];
    expect({ organizationId, benchmarkId }).toEqual({ organizationId: "org1", benchmarkId: "b1" });
    expect(JSON.parse(JSON.stringify(data))).not.toHaveProperty("tierGroupId");
    expect(mocks.siteUpdate).not.toHaveBeenCalled();
  });

  it("site: editing a tiered benchmark keeps its tier fields", async () => {
    render(<BenchmarkForm {...site} open onClose={vi.fn()} benchmark={tiered} />);
    fireEvent.submit(screen.getByRole("button", { name: "Update Benchmark" }).closest("form")!);
    await waitFor(() => expect(mocks.siteUpdate).toHaveBeenCalled());
    expect(mocks.siteUpdate.mock.calls[0][0]).toMatchObject({
      id: "b1",
      data: { tierGroupId: tiered.tierGroupId, tierOrder: 1, tierName: "Elite", tierColor: "gold", minValue: 4.2, maxValue: 4.5 },
    });
  });

  it("edits a saved benchmark that has no gender", async () => {
    render(<BenchmarkForm {...org} open onClose={vi.fn()} benchmark={{ ...tiered, gender: null }} />);
    fireEvent.submit(screen.getByRole("button", { name: "Update Benchmark" }).closest("form")!);
    await waitFor(() => expect(mocks.update).toHaveBeenCalled());
    expect(mocks.update.mock.calls[0][0].data.gender).toBeUndefined();
  });

  it("saves the third gender option as Not Specified", async () => {
    render(<BenchmarkForm {...org} open onClose={vi.fn()} benchmark={tiered} />);
    const gender = screen.getByRole("option", { name: "All Genders" }).closest("select")!;
    const third = gender.options[gender.options.length - 1].value;
    fireEvent.change(gender, { target: { value: third } });
    fireEvent.submit(screen.getByRole("button", { name: "Update Benchmark" }).closest("form")!);
    await waitFor(() => expect(mocks.update).toHaveBeenCalled());
    expect(mocks.update.mock.calls[0][0].data.gender).toBe("Not Specified");
  });

  // undefined: the list is still loading; []: it failed
  it.each([undefined, []])("site: keeps the tier group when the tier group list is %j", async (tierGroups) => {
    mocks.tierGroups = tierGroups;
    // the pages keep the dialog mounted and pass the benchmark later
    const { rerender } = render(<BenchmarkForm {...site} open={false} onClose={vi.fn()} benchmark={null} />);
    rerender(<BenchmarkForm {...site} open onClose={vi.fn()} benchmark={tiered} />);
    fireEvent.submit(screen.getByRole("button", { name: "Update Benchmark" }).closest("form")!);
    await waitFor(() => expect(mocks.siteUpdate).toHaveBeenCalled());
    expect(mocks.siteUpdate.mock.calls[0][0].data.tierGroupId).toBe(tiered.tierGroupId);
  });
});
