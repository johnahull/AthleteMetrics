import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";

vi.mock("@/lib/benchmark-sets-api", () => ({
  useCreateBenchmarkSet: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateBenchmarkSet: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("@/lib/sports-api", () => ({ useSports: () => ({ data: [] }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

import { BenchmarkSetForm } from "../BenchmarkSetForm";

describe("BenchmarkSetForm", () => {
  it("fills the form when the set to edit arrives after mount", () => {
    const props = { onClose: vi.fn(), organizationId: "org1" };
    const set = { id: "s1", name: "Varsity set", description: "Fall targets" } as any;
    // The list and detail pages keep the dialog mounted and pass the set later
    const { rerender } = render(<BenchmarkSetForm {...props} open={false} benchmarkSet={null} />);
    rerender(<BenchmarkSetForm {...props} open benchmarkSet={set} />);

    expect(screen.getByLabelText("Name *")).toHaveValue("Varsity set");
    expect(screen.getByLabelText("Description")).toHaveValue("Fall targets");
  });
});
