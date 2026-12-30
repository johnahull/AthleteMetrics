import React from "react";
import { beforeEach, describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  createOrg: vi.fn(),
  createSite: vi.fn(),
  update: vi.fn(),
  useCreateOrg: vi.fn(),
}));

vi.mock("@/lib/benchmark-sets-api", () => ({
  useCreateBenchmarkSet: (orgId: string) => {
    mocks.useCreateOrg(orgId);
    return { mutateAsync: mocks.createOrg, isPending: false };
  },
  useUpdateBenchmarkSet: () => ({ mutateAsync: mocks.update, isPending: false }),
  useCreateSiteBenchmarkSet: () => ({ mutateAsync: mocks.createSite, isPending: false }),
  useUpdateSiteBenchmarkSet: () => ({ mutateAsync: mocks.update, isPending: false }),
}));
// Radix Select cannot be driven in happy-dom: stand in a native select
vi.mock("@/components/ui/select", () => ({
  Select: ({ value, onValueChange, children }: any) => (
    <select value={value} onChange={(e) => onValueChange(e.target.value)}>
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: any) => <>{children}</>,
  SelectItem: ({ value, children }: any) => <option value={value}>{children}</option>,
}));
vi.mock("@/lib/sports-api", () => ({ useSports: () => ({ data: [{ code: "SOCCER", name: "Soccer" }] }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

import { BenchmarkSetForm } from "../BenchmarkSetForm";

const scopes = [
  { scope: "organization", organizationId: "org1" },
  { scope: "site" },
] as const;

beforeEach(() => vi.clearAllMocks());

describe.each(scopes)("BenchmarkSetForm ($scope)", (scopeProps) => {
  const props = { ...scopeProps, onClose: vi.fn() };
  const set = { id: "s1", name: "Varsity set", description: "Fall targets" } as any;

  it("fills the form when the set to edit arrives after mount", () => {
    // The list and detail pages keep the dialog mounted and pass the set later
    const { rerender } = render(<BenchmarkSetForm {...props} open={false} benchmarkSet={null} />);
    rerender(<BenchmarkSetForm {...props} open benchmarkSet={set} />);

    expect(screen.getByLabelText("Name *")).toHaveValue("Varsity set");
    expect(screen.getByLabelText("Description")).toHaveValue("Fall targets");
  });

  it("keeps what was typed when the same set is refetched", () => {
    const { rerender } = render(<BenchmarkSetForm {...props} open benchmarkSet={set} />);
    fireEvent.change(screen.getByLabelText("Name *"), { target: { value: "Typed" } });
    rerender(<BenchmarkSetForm {...props} open benchmarkSet={{ ...set }} />);
    expect(screen.getByLabelText("Name *")).toHaveValue("Typed");
  });

  it("creates the set in its own scope", async () => {
    const isSite = scopeProps.scope === "site";
    render(<BenchmarkSetForm {...props} open benchmarkSet={null} />);
    expect(
      screen.getByRole("heading", { name: isSite ? "Create Site Benchmark Set" : "Create Benchmark Set" }),
    ).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Name *"), { target: { value: "New set" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));

    const [used, unused] = isSite ? [mocks.createSite, mocks.createOrg] : [mocks.createOrg, mocks.createSite];
    await waitFor(() => expect(used).toHaveBeenCalledWith(expect.objectContaining({ name: "New set", isTemplate: isSite })));
    expect(unused).not.toHaveBeenCalled();
    if (!isSite) expect(mocks.useCreateOrg).toHaveBeenCalledWith("org1");
  });

  it("clears the sport, level and gender filters of a saved set", async () => {
    const filtered = { ...set, sport: "SOCCER", level: "College", gender: "Female" };
    render(<BenchmarkSetForm {...props} open benchmarkSet={filtered} />);
    for (const select of screen.getAllByRole("combobox")) {
      fireEvent.change(select, { target: { value: "__none__" } });
      expect(select).toHaveValue("__none__");
    }
    fireEvent.click(screen.getByRole("button", { name: "Update" }));

    await waitFor(() =>
      expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({ sport: null, level: null, gender: null })),
    );
  });

  it("creates a set after a filter is set back to All", async () => {
    render(<BenchmarkSetForm {...props} open benchmarkSet={null} />);
    fireEvent.change(screen.getByLabelText("Name *"), { target: { value: "New set" } });
    for (const select of screen.getAllByRole("combobox")) {
      fireEvent.change(select, { target: { value: (select as HTMLSelectElement).options[1].value } });
      fireEvent.change(select, { target: { value: "__none__" } });
    }
    fireEvent.click(screen.getByRole("button", { name: "Create" }));

    const create = scopeProps.scope === "site" ? mocks.createSite : mocks.createOrg;
    await waitFor(() => expect(create).toHaveBeenCalled());
    const [data] = create.mock.calls[0];
    expect([data.sport, data.level, data.gender]).toEqual([undefined, undefined, undefined]);
  });

  it("creates a set without filters as unset, not empty strings", async () => {
    render(<BenchmarkSetForm {...props} open benchmarkSet={null} />);
    fireEvent.change(screen.getByLabelText("Name *"), { target: { value: "New set" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));

    const create = scopeProps.scope === "site" ? mocks.createSite : mocks.createOrg;
    await waitFor(() => expect(create).toHaveBeenCalled());
    const [data] = create.mock.calls[0];
    expect([data.sport, data.level, data.gender]).toEqual([undefined, undefined, undefined]);
  });
});
