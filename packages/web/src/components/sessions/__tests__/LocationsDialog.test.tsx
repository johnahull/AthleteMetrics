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

const austin = { id: "l1", publicArea: "Austin", address: "1 Track Rd", mapUrl: null, retired: false };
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
    await waitFor(() => expect(api.put).toHaveBeenCalledWith("/session-locations/l1", { publicArea: "Austin", address: "2 Track Rd", mapUrl: null }));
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

  it("needs a public area, and an address or a map link", async () => {
    await open();
    await userEvent.click(screen.getByRole("button", { name: "Add location" }));
    expect(await screen.findByText("Enter the public area")).toBeInTheDocument();
    expect(screen.getByText("Enter an address, a map link, or both")).toBeInTheDocument();
    expect(api.post).not.toHaveBeenCalled();
  });

  it("adds a location with only a map link", async () => {
    await open();
    await userEvent.type(screen.getByLabelText("Public area"), "Waco");
    await userEvent.type(screen.getByLabelText("Map link"), "maps.example.com");
    await userEvent.click(screen.getByRole("button", { name: "Add location" }));
    expect(await screen.findByText(/starts with https:/)).toBeInTheDocument();
    await userEvent.clear(screen.getByLabelText("Map link"));
    await userEvent.type(screen.getByLabelText("Map link"), "https://maps.example.com/waco");
    await userEvent.click(screen.getByRole("button", { name: "Add location" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/organizations/o1/session-locations", { publicArea: "Waco", address: null, mapUrl: "https://maps.example.com/waco" }));
  });

  it("shows the map link of a location without an address, and puts it in the form", async () => {
    const mapUrl = "https://maps.example.com/waco";
    api.get.mockResolvedValue([austin, { id: "l2", publicArea: "Waco", address: null, mapUrl, retired: false }]);
    await open();
    const link = screen.getByRole("link", { name: "Map of Waco" });
    expect(link).toHaveAttribute("href", mapUrl);
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    await userEvent.click(screen.getByRole("button", { name: "Edit Waco, maps.example.com/waco" }));
    expect(screen.getByLabelText("Map link")).toHaveValue(mapUrl);
    expect(screen.getByLabelText("Address")).toHaveValue("");
  });
});
