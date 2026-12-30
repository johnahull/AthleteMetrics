import React from "react";
import { beforeEach, describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const mocks = vi.hoisted(() => ({
  siteQuery: vi.fn(),
  orgQuery: vi.fn(),
  siteDelete: vi.fn(),
  orgDelete: vi.fn(),
  siteUpdate: vi.fn(),
  orgUpdate: vi.fn(),
  navigate: vi.fn(),
}));

vi.mock("@/lib/benchmark-sets-api", () => ({
  useSiteBenchmarkSets: mocks.siteQuery,
  useBenchmarkSets: mocks.orgQuery,
  useDeleteSiteBenchmarkSet: () => ({ mutateAsync: mocks.siteDelete }),
  useDeleteBenchmarkSet: () => ({ mutateAsync: mocks.orgDelete }),
  useUpdateSiteBenchmarkSet: () => ({ mutateAsync: mocks.siteUpdate, isPending: false }),
  useUpdateBenchmarkSet: () => ({ mutateAsync: mocks.orgUpdate, isPending: false }),
  useToggleSiteBenchmarkSetVisibility: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ user: { isSiteAdmin: true } }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("wouter", () => ({ useLocation: () => ["/", mocks.navigate] }));
vi.mock("../BenchmarkSetForm", () => ({ BenchmarkSetForm: () => null }));

import { BenchmarkSetList } from "../BenchmarkSetList";

const set = (id: string, name: string, organizationId: string | null) => ({
  id, name, organizationId, isActive: true, isTemplate: false, createdAt: "2026-01-01T00:00:00Z",
});
const siteSet = set("s1", "Site set", null);
const orgSet = set("o1", "Org set", "org1");

beforeEach(() => {
  vi.clearAllMocks();
  mocks.siteQuery.mockReturnValue({ data: [siteSet], isLoading: false, error: null });
  mocks.orgQuery.mockReturnValue({ data: [orgSet, siteSet], isLoading: false, error: null });
});

describe("BenchmarkSetList: site scope", () => {
  it("lets a site admin open, toggle and delete a site set, after confirmation", async () => {
    render(<BenchmarkSetList scope="site" />);
    expect(mocks.siteQuery).toHaveBeenLastCalledWith(false, true);
    expect(screen.getByTestId("new-site-benchmark-set-button")).toBeInTheDocument();
    expect(screen.queryByLabelText("Show Hidden")).not.toBeInTheDocument();
    expect(screen.queryByText("Org set")).not.toBeInTheDocument();

    fireEvent.click(screen.getByText("Site set"));
    expect(mocks.navigate).toHaveBeenCalledWith("/benchmark-sets/s1");

    fireEvent.click(screen.getByLabelText("Active"));
    await waitFor(() => expect(mocks.siteUpdate).toHaveBeenCalledWith({ isActive: false }));

    await userEvent.click(document.querySelector('[aria-haspopup="menu"]')!);
    expect(await screen.findByText("View Details")).toBeInTheDocument();
    await userEvent.click(screen.getByText("Delete"));
    expect(mocks.siteDelete).not.toHaveBeenCalled();
    await userEvent.click(await screen.findByRole("button", { name: "Delete" }));
    await waitFor(() => expect(mocks.siteDelete).toHaveBeenCalledWith("s1"));
    expect(mocks.orgDelete).not.toHaveBeenCalled();
    expect(mocks.orgUpdate).not.toHaveBeenCalled();
  });
});

describe("BenchmarkSetList: organization scope", () => {
  it("keeps site sets read-only and never enables the site query", () => {
    render(<BenchmarkSetList scope="organization" organizationId="org1" />);
    expect(mocks.siteQuery).toHaveBeenLastCalledWith(false, false);
    expect(mocks.orgQuery.mock.calls[0][0]).toBe("org1");
    expect(screen.getByTestId("new-benchmark-set-button")).toBeInTheDocument();
    expect(screen.getByLabelText("Show Hidden")).toBeInTheDocument();
    // two cards, but only the organization's own set has a menu and an Active switch
    expect(document.querySelectorAll('[aria-haspopup="menu"]')).toHaveLength(1);
    expect(screen.getAllByLabelText("Active")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Hide" })).toBeInTheDocument();

    fireEvent.click(screen.getByText("Org set"));
    expect(mocks.navigate).toHaveBeenCalledWith("/organizations/org1/benchmark-sets/o1");
  });
});
