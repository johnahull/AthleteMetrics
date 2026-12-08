import { describe, it, expect } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import { KinogramButton } from "../KinogramButton";

describe("KinogramButton (AM-FEAT-035)", () => {
  it("opens the kinogram full-size, closes with Escape and returns focus to the button", async () => {
    render(<KinogramButton id="r1" title="Rep 2" updatedAt="u1" />);
    const button = screen.getByRole("button", { name: "Kinogram: Rep 2" });
    expect(screen.queryByRole("dialog")).toBeNull();
    await userEvent.click(button);
    const img = await screen.findByAltText("Kinogram: Rep 2");
    expect(img).toHaveAttribute("src", "/api/athlete-form-reviews/r1/image?v=u1");
    expect(img).toHaveClass("max-h-[80vh]", "object-contain", "w-full");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(button).toHaveFocus();
  });

  it("can render a custom trigger (a thumbnail) with the same accessible name", () => {
    render(<KinogramButton id="r1" title="Rep 2" className="block"><span>thumb</span></KinogramButton>);
    expect(screen.getByRole("button", { name: "Kinogram: Rep 2" })).toHaveTextContent("thumb");
  });
});
