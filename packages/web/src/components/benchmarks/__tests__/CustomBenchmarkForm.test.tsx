import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({ create: vi.fn(), toast: vi.fn() }));

vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: [{ code: "DASH_40YD", label: "40 Yard Dash" }] }),
}));
vi.mock("@/lib/benchmarks-api", () => ({
  useCreateCustomBenchmark: () => ({ mutateAsync: mocks.create, isPending: false }),
  useUpdateCustomBenchmark: () => ({ mutateAsync: vi.fn(), isPending: false }),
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

import { CustomBenchmarkForm } from "../CustomBenchmarkForm";

function fillRange(min: string, max: string) {
  render(<CustomBenchmarkForm open onClose={vi.fn()} organizationId="org1" benchmark={null} />);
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
  mocks.create.mockReset();
  mocks.toast.mockReset();
});

describe("CustomBenchmarkForm", () => {
  it("saves a new range benchmark without a single target value", async () => {
    fillRange("4.2", "4.5");

    await waitFor(() => expect(mocks.create).toHaveBeenCalled());
    const { data } = mocks.create.mock.calls[0][0];
    expect(data).toMatchObject({ comparisonOperator: "range", minValue: 4.2, maxValue: 4.5 });
    expect(data.benchmarkValue).toBeUndefined();
  });

  it("drops a target value typed before switching to a range", async () => {
    render(<CustomBenchmarkForm open onClose={vi.fn()} organizationId="org1" benchmark={null} />);
    const [metric, type] = screen.getAllByRole("combobox");
    fireEvent.change(metric, { target: { value: "DASH_40YD" } });
    fireEvent.change(screen.getByLabelText("Benchmark Name *"), { target: { value: "Window" } });
    fireEvent.change(screen.getByLabelText(/Target Value/), { target: { value: "5" } });
    fireEvent.change(type, { target: { value: "range" } });
    fireEvent.change(screen.getByLabelText("Minimum Value *"), { target: { value: "4" } });
    fireEvent.change(screen.getByLabelText("Maximum Value *"), { target: { value: "5" } });
    fireEvent.submit(screen.getByRole("button", { name: "Create Benchmark" }).closest("form")!);

    await waitFor(() => expect(mocks.create).toHaveBeenCalled());
    expect(mocks.create.mock.calls[0][0].data.benchmarkValue).toBeUndefined();
  });

  it("shows a toast when validation fails", async () => {
    fillRange("4.5", "4.2");

    await waitFor(() =>
      expect(mocks.toast).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Validation Error",
          description: "minValue must be less than maxValue",
        }),
      ),
    );
    expect(mocks.create).not.toHaveBeenCalled();
  });
});
