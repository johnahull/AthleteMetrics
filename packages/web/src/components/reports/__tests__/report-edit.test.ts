import { describe, it, expect } from "vitest";
import { buildReportUpdate, reportToForm } from "../report-edit";
import type { Report } from "@/types/report-types";

const report = (reportType: "team" | "individual", config: Record<string, unknown>) =>
  ({ id: "r1", organizationId: "org-1", name: "Spring", description: "d", reportType, config }) as unknown as Report;

const base = { timeframe: { type: "preset", preset: "season" }, metrics: ["FLY10_TIME", "VERTICAL_JUMP"] };
const individual = {
  ...base,
  athleteId: "a1",
  audience: "parent",
  groupComparison: false,
  filters: { gender: "Male" },
  benchmarks: { site: ["s1", "s2"], custom: ["c1"] },
  charts: { radar: false, benchmarkStanding: true, trends: true, distribution: false, fvProfile: false, sprintRuns: true, sprintRunsDetail: "summary", flyRuns: false },
};

describe("buildReportUpdate", () => {
  it("keeps the settings the edit page does not offer", () => {
    const r = report("individual", individual);
    const { config } = buildReportUpdate(r, { ...reportToForm(r), site: ["s1"], custom: [] }, true);
    expect(config).toEqual({ ...individual, benchmarks: { site: ["s1"], custom: [] } });
  });

  it("keeps the stored Force-Velocity choice while the module is off or still loading", () => {
    const r = report("individual", { ...individual, charts: { ...individual.charts, fvProfile: true } });
    const { config } = buildReportUpdate(r, { ...reportToForm(r), chartsTouched: true }, false);
    expect(config.charts).toMatchObject({ fvProfile: true });
  });

  it("keeps an event report's timeframe as stored, and shows a preset for a custom one", () => {
    const timeframe = { type: "custom", customStart: "2026-03-05", customEnd: "2026-03-01" };
    const r = report("team", { ...base, timeframe, eventId: "e1" });
    expect(buildReportUpdate(r, reportToForm(r), false).config.timeframe).toEqual(timeframe);
    expect(reportToForm(r).timeframe.preset).toBe("all_time");
  });

  it("leaves a report without charts without charts", () => {
    const r = report("individual", { ...base, athleteId: "a1" });
    const { config } = buildReportUpdate(r, reportToForm(r), true);
    expect(config).not.toHaveProperty("charts");
    expect(config).not.toHaveProperty("benchmarks");
  });

  it("keeps the run section level when another chart changes", () => {
    const r = report("individual", individual);
    const form = reportToForm(r);
    const { config } = buildReportUpdate(r, { ...form, charts: { ...form.charts, trends: false }, chartsTouched: true }, true);
    expect(config.charts).toMatchObject({ trends: false, sprintRuns: true, sprintRunsDetail: "summary", radar: false, distribution: false, fvProfile: false });
  });

  it("writes only team chart keys for a team report", () => {
    const r = report("team", { ...base, charts: { leaderboard: true } });
    const form = reportToForm(r);
    const { config } = buildReportUpdate(r, { ...form, charts: { ...form.charts, boxSwarm: true }, chartsTouched: true }, false);
    expect(config.charts).toEqual({ benchmarkStanding: false, trends: false, leaderboard: true, tierDistribution: false, boxSwarm: true });
  });

  it("drops weights of removed metrics and turns an empty composite off", () => {
    const r = report("team", { ...base, compositeIndex: { enabled: true, weights: { FLY10_TIME: 0.5, VERTICAL_JUMP: 0.5 } } });
    const form = reportToForm(r);
    expect(buildReportUpdate(r, { ...form, metrics: ["FLY10_TIME"] }, false).config.compositeIndex).toEqual({ enabled: true, weights: { FLY10_TIME: 0.5 } });
    expect(buildReportUpdate(r, { ...form, metrics: ["RSI"] }, false).config.compositeIndex).toEqual({ enabled: false, weights: {} });
  });

  it("sends only the fields of the chosen timeframe type, and an empty description as a string", () => {
    const r = report("team", base);
    const form = { ...reportToForm(r), description: "", timeframe: { type: "custom" as const, preset: "season" as const, customStart: "2026-01-01", customEnd: "2026-02-01" } };
    const update = buildReportUpdate(r, form, false);
    expect(update.description).toBe("");
    expect(update.config.timeframe).toEqual({ type: "custom", customStart: "2026-01-01", customEnd: "2026-02-01" });
  });
});
