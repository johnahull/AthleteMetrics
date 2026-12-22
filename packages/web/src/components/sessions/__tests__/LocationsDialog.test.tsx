import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { LocationsDialog } from "../LocationsDialog";

const toast = vi.fn();
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
const api = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn(), post: vi.fn() }));
vi.mock("@/lib/api", () => ({ apiClient: api }));

const austin = { id: "l1", publicArea: "Austin", address: "1 Track Rd", retired: false };
const open = async () => {
  render(<QueryClientProvider client={new QueryClient()}><LocationsDialog organizationId="o1" /></QueryClientProvider>);
  await userEvent.click(screen.getByRole("button", { name: "Manage locations" }));
  await screen.findByText("1 Track Rd");
};

beforeEach(() => {
  vi.clearAllMocks();
  api.get.mockResolvedValue([austin]);
  api.put.mockResolvedValue(austin);
  api.post.mockResolvedValue({ ...austin, retired: true });
});

describe("LocationsDialog", () => {
  it("edits a location", async () => {
    await open();
    await userEvent.click(screen.getByRole("button", { name: "Edit Austin, 1 Track Rd" }));
    const address = screen.getByLabelText("Address");
    expect(address).toHaveValue("1 Track Rd");
    await userEvent.clear(address);
    await userEvent.type(address, "2 Track Rd");
    await userEvent.click(screen.getByRole("button", { name: "Save location" }));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith("/session-locations/l1", { publicArea: "Austin", address: "2 Track Rd" }));
    // Back to adding
    expect(await screen.findByRole("button", { name: "Add location" })).toBeInTheDocument();
  });

  it("retires a location after a confirmation", async () => {
    await open();
    await userEvent.click(screen.getByRole("button", { name: "Retire Austin, 1 Track Rd" }));
    expect(api.post).not.toHaveBeenCalled();
    await userEvent.click(within(await screen.findByRole("dialog", { name: /retire/i })).getByRole("button", { name: "Retire" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/session-locations/l1/retire", {}));
  });

  it("needs both fields", async () => {
    await open();
    await userEvent.click(screen.getByRole("button", { name: "Add location" }));
    expect(await screen.findByText("Enter the public area")).toBeInTheDocument();
    expect(screen.getByText("Enter the address")).toBeInTheDocument();
    expect(api.post).not.toHaveBeenCalled();
  });
});
