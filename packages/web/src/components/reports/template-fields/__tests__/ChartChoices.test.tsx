import { describe, it, expect, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ChartChoices } from "../ChartChoices";
import { chartItems } from "../chart-items";

const labels = { team: "Team", teams: "Teams", athlete: "Athlete", athletes: "Athletes" } as Parameters<typeof chartItems>[1];

describe("chartItems", () => {
  it("offers boxSwarm for team and distribution for individual, never the other way round", () => {
    const team = chartItems("team", labels, false).map(([k]) => k);
    const individual = chartItems("individual", labels, false).map(([k]) => k);
    expect(team).toContain("boxSwarm");
    expect(team).not.toContain("distribution");
    expect(individual).toContain("distribution");
    expect(individual).not.toContain("boxSwarm");
  });

  it("offers flying runs for individual reports only", () => {
    expect(chartItems("individual", labels, false).map(([k]) => k)).toContain("flyRuns");
    expect(chartItems("team", labels, false).map(([k]) => k)).not.toContain("flyRuns");
    const description = chartItems("individual", labels, false).find(([k]) => k === "flyRuns")?.[2];
    expect(description).toMatch(/20 yd fly/);
    expect(description).toMatch(/10 m fly/);
  });

  it("offers fvProfile only when sprint-FV is enabled", () => {
    expect(chartItems("individual", labels, false).map(([k]) => k)).not.toContain("fvProfile");
    expect(chartItems("individual", labels, true).map(([k]) => k)).toContain("fvProfile");
  });
});

describe("ChartChoices", () => {
  const items = chartItems("individual", labels, false);

  it("keeps the default chart-<key> ids without a prefix and prefixes them when asked", () => {
    const { container, rerender } = render(<ChartChoices items={items} value={{}} onChange={() => {}} onLevelChange={() => {}} />);
    expect(container.querySelector("#chart-trends")).not.toBeNull();
    rerender(<ChartChoices items={items} value={{}} onChange={() => {}} onLevelChange={() => {}} idPrefix="team" />);
    expect(container.querySelector("#chart-trends")).toBeNull();
    expect(container.querySelector("#team-chart-trends")).not.toBeNull();
  });

  it("treats a missing key as checked and reports changes", async () => {
    const onChange = vi.fn();
    render(<ChartChoices items={items} value={{ trends: false }} onChange={onChange} onLevelChange={() => {}} />);
    expect(screen.getByRole("checkbox", { name: /Progress over time/ })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: /Benchmark standing/ })).toBeChecked();
    await userEvent.click(screen.getByRole("checkbox", { name: /Progress over time/ }));
    expect(onChange).toHaveBeenCalledWith("trends", true);
  });

  it("shows a disabled chart unchecked and unclickable; without isDisabled everything is editable", () => {
    const { rerender } = render(
      <ChartChoices items={items} value={{ radar: true }} onChange={() => {}} onLevelChange={() => {}} isDisabled={(k) => k === "radar"} />,
    );
    const radar = screen.getByRole("checkbox", { name: /radar/ });
    expect(radar).toBeDisabled();
    expect(radar).not.toBeChecked();
    rerender(<ChartChoices items={items} value={{ radar: true }} onChange={() => {}} onLevelChange={() => {}} />);
    expect(screen.getByRole("checkbox", { name: /radar/ })).toBeEnabled();
    expect(screen.getByRole("checkbox", { name: /radar/ })).toBeChecked();
  });

  describe("run sections", () => {
    const sprint = () => screen.getByRole("radiogroup", { name: /Sprint runs/ });
    const fly = () => screen.getByRole("radiogroup", { name: /Flying runs/ });

    it("shows Off / Summary / Every run instead of a checkbox, with the current level checked", () => {
      render(
        <ChartChoices items={items} value={{ sprintRuns: true, sprintRunsDetail: "summary", flyRuns: false }} onChange={() => {}} onLevelChange={() => {}} />,
      );
      expect(screen.queryByRole("checkbox", { name: /Sprint runs/ })).toBeNull();
      expect(screen.queryByRole("checkbox", { name: /Flying runs/ })).toBeNull();
      expect(within(sprint()).getAllByRole("radio").map((r) => r.textContent)).toEqual(["Off", "Summary", "Every run"]);
      expect(within(sprint()).getByRole("radio", { name: "Summary" })).toHaveAttribute("aria-checked", "true");
      expect(within(fly()).getByRole("radio", { name: "Off" })).toHaveAttribute("aria-checked", "true");
      // Flying has no run list yet: Off / Summary only
      expect(within(fly()).getAllByRole("radio").map((r) => r.textContent)).toEqual(["Off", "Summary"]);
    });

    it("shows a stored flying full level as Summary, so a radio is always checked", () => {
      render(<ChartChoices items={items} value={{ sprintRuns: false, flyRuns: true, flyRunsDetail: "full" }} onChange={() => {}} onLevelChange={() => {}} />);
      expect(within(fly()).queryByRole("radio", { name: "Every run" })).toBeNull();
      expect(within(fly()).getByRole("radio", { name: "Summary" })).toHaveAttribute("aria-checked", "true");
      expect(screen.queryByRole("status")).toBeNull();
    });

    it("shows the legacy level when a section is on without one: sprint every run, fly summary", () => {
      render(<ChartChoices items={items} value={{ sprintRuns: true, flyRuns: true }} onChange={() => {}} onLevelChange={() => {}} />);
      expect(within(sprint()).getByRole("radio", { name: "Every run" })).toHaveAttribute("aria-checked", "true");
      expect(within(fly()).getByRole("radio", { name: "Summary" })).toHaveAttribute("aria-checked", "true");
    });

    it("reports a level picked by click or keyboard, and never reports an empty choice", async () => {
      const onLevelChange = vi.fn();
      const onChange = vi.fn();
      render(<ChartChoices items={items} value={{ sprintRuns: true, sprintRunsDetail: "summary" }} onChange={onChange} onLevelChange={onLevelChange} />);
      await userEvent.click(within(sprint()).getByRole("radio", { name: "Every run" }));
      expect(onLevelChange).toHaveBeenLastCalledWith("sprintRuns", "full");
      // Clicking the checked level again must not turn the section off
      onLevelChange.mockClear();
      await userEvent.click(within(sprint()).getByRole("radio", { name: "Summary" }));
      expect(onLevelChange).not.toHaveBeenCalled();
      // Keyboard: arrow to Off, Space picks it
      within(sprint()).getByRole("radio", { name: "Summary" }).focus();
      await userEvent.keyboard("{ArrowLeft}");
      expect(within(sprint()).getByRole("radio", { name: "Off" })).toHaveFocus();
      await userEvent.keyboard(" ");
      expect(onLevelChange).toHaveBeenLastCalledWith("sprintRuns", "off");
      expect(onChange).not.toHaveBeenCalled();
    });

    it("explains the levels and warns about public links only for Every run", () => {
      const { rerender } = render(
        <ChartChoices items={items} value={{ sprintRuns: true, sprintRunsDetail: "summary" }} onChange={() => {}} onLevelChange={() => {}} />,
      );
      expect(screen.getByText(/Summary: best and change tiles/)).toBeInTheDocument();
      expect(screen.queryByText(/same tiles for now/)).toBeNull();
      expect(screen.queryByText(/Public links.*every run/i)).toBeNull();
      const hint = screen.getByText(/Summary: best and change tiles/);
      expect(sprint().getAttribute("aria-describedby")).toBe(hint.id);
      rerender(<ChartChoices items={items} value={{ sprintRuns: true, sprintRunsDetail: "full" }} onChange={() => {}} onLevelChange={() => {}} />);
      const warning = screen.getByRole("status");
      expect(warning).toHaveTextContent(/Public links.*every run/i);
      expect(sprint().getAttribute("aria-describedby")?.split(" ")).toEqual([hint.id, warning.id]);
    });
  });
});
