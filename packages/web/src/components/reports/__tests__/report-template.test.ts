import { describe, it, expect } from "vitest";
import { templateToFormValues, formToTemplate, setTemplateCharts, type ReportTemplateData } from "../report-template";
import { DEFAULT_CHART_SELECTION } from "@shared/report-charts";

const template: ReportTemplateData = {
  id: "t1",
  name: "Speed",
  description: null,
  metrics: ["FLY10_TIME", "OLD_METRIC"],
  benchmarkSetIds: ["set-a", "set-gone"],
  siteBenchmarkIds: ["s1", "s-gone"],
  customBenchmarkIds: ["c1"],
  charts: { team: { trends: false }, individual: { radar: false } },
};

const available = {
  enabledMetricCodes: new Set(["FLY10_TIME"]),
  availableSetIds: new Set(["set-a"]),
  enabledBenchmarkIds: { site: new Set(["s1"]), custom: new Set(["c1"]) },
};

describe("templateToFormValues", () => {
  it("drops unavailable items directly and counts them", () => {
    const { values, droppedCount } = templateToFormValues(template, "team", available);
    expect(values.metrics).toEqual(["FLY10_TIME"]);
    expect(values.benchmarkSetIds).toEqual(["set-a"]);
    expect(values.siteBenchmarks).toEqual(["s1"]);
    expect(values.customBenchmarks).toEqual(["c1"]);
    expect(droppedCount).toBe(3);
  });

  it("merges the current report type's charts over the defaults", () => {
    expect(templateToFormValues(template, "team", available).values.charts).toEqual({
      ...DEFAULT_CHART_SELECTION,
      trends: false,
    });
    expect(templateToFormValues(template, "individual", available).values.charts).toEqual({
      ...DEFAULT_CHART_SELECTION,
      radar: false,
    });
  });

  it("uses defaults when the template has no charts for the type", () => {
    const { values } = templateToFormValues({ ...template, charts: {} }, "team", available);
    expect(values.charts).toEqual(DEFAULT_CHART_SELECTION);
  });
});

describe("formToTemplate", () => {
  const form = {
    metrics: ["FLY10_TIME"],
    benchmarkSetIds: ["set-a"],
    siteBenchmarks: ["s1"],
    customBenchmarks: [],
    charts: { ...DEFAULT_CHART_SELECTION, benchmarkStanding: false },
  };

  it("saves current-type charts over the template's other-type charts", () => {
    const out = formToTemplate(form, "team", { charts: { individual: { radar: false } } });
    expect(out).toMatchObject({
      metrics: ["FLY10_TIME"],
      benchmarkSetIds: ["set-a"],
      siteBenchmarkIds: ["s1"],
      customBenchmarkIds: [],
    });
    expect(out.charts.individual).toEqual({ radar: false });
    expect(out.charts.team).toEqual({
      benchmarkStanding: false,
      trends: true,
      boxSwarm: true,
      leaderboard: true,
      tierDistribution: true,
    });
  });

  it("saves only the individual chart keys for an individual report", () => {
    const out = formToTemplate(form, "individual", undefined);
    expect(Object.keys(out.charts)).toEqual(["individual"]);
    expect(out.charts.individual).toEqual({
      radar: true,
      benchmarkStanding: false,
      trends: true,
      distribution: true,
      fvProfile: true,
      sprintRuns: true,
      flyRuns: false,
    });
  });

  it("round-trips a saved sprintRuns choice", () => {
    const out = formToTemplate({ ...form, charts: { ...form.charts, sprintRuns: false } }, "individual", undefined);
    expect(out.charts.individual?.sprintRuns).toBe(false);
    const { values } = templateToFormValues({ ...template, charts: out.charts }, "individual", available);
    expect(values.charts.sprintRuns).toBe(false);
  });
});

describe("flyRuns in templates", () => {
  it("round-trips a saved flyRuns choice, and a template saved without it leaves it off", () => {
    const form = {
      metrics: ["FLY10_TIME"], benchmarkSetIds: [], siteBenchmarks: [], customBenchmarks: [],
      charts: { ...DEFAULT_CHART_SELECTION, flyRuns: true },
    };
    const out = formToTemplate(form, "individual", undefined);
    expect(out.charts.individual?.flyRuns).toBe(true);
    expect(templateToFormValues({ ...template, charts: out.charts }, "individual", available).values.charts.flyRuns).toBe(true);
    expect(templateToFormValues({ ...template, charts: { individual: { sprintRuns: true } } }, "individual", available).values.charts.flyRuns).toBe(false);
  });
});

describe("setTemplateCharts", () => {
  it("replaces one report type and keeps the other exactly as stored", () => {
    const stored = { team: { trends: false }, individual: { radar: false } };
    const next = setTemplateCharts(stored, "team", { ...DEFAULT_CHART_SELECTION, trends: true, leaderboard: false });
    expect(next.individual).toBe(stored.individual);
    expect(next.team).toEqual({ benchmarkStanding: true, trends: true, boxSwarm: true, leaderboard: false, tierDistribution: true });
  });

  it("writes only the keys the report type uses", () => {
    const next = setTemplateCharts({}, "individual", DEFAULT_CHART_SELECTION);
    expect(Object.keys(next.individual!).sort()).toEqual(
      ["benchmarkStanding", "distribution", "flyRuns", "fvProfile", "radar", "sprintRuns", "trends"],
    );
    expect(next.team).toBeUndefined();
  });
});

describe("run levels in templates", () => {
  const form = (charts: object) => ({
    metrics: ["FLY10_TIME"], benchmarkSetIds: [], siteBenchmarks: [], customBenchmarks: [],
    charts: { ...DEFAULT_CHART_SELECTION, ...charts },
  });

  it("an old template with sprint runs on and no level stays without a level (legacy every run, never summary)", () => {
    const old = { ...template, charts: { individual: { sprintRuns: true, flyRuns: true } } };
    const { values } = templateToFormValues(old, "individual", available);
    expect(values.charts).not.toHaveProperty("sprintRunsDetail");
    expect(values.charts).not.toHaveProperty("flyRunsDetail");
    const out = formToTemplate(values as Parameters<typeof formToTemplate>[0], "individual", old);
    expect(Object.keys(out.charts.individual!)).not.toContain("sprintRunsDetail");
    expect(Object.keys(out.charts.individual!)).not.toContain("flyRunsDetail");
  });

  it("round-trips saved levels", () => {
    const out = formToTemplate(form({ sprintRunsDetail: "summary", flyRuns: true, flyRunsDetail: "full" }), "individual", undefined);
    expect(out.charts.individual).toMatchObject({ sprintRuns: true, sprintRunsDetail: "summary", flyRuns: true, flyRunsDetail: "full" });
    expect(templateToFormValues({ ...template, charts: out.charts }, "individual", available).values.charts)
      .toMatchObject({ sprintRunsDetail: "summary", flyRunsDetail: "full" });
  });

  it("setTemplateCharts carries levels for individual and never writes them for team", () => {
    const value = { ...DEFAULT_CHART_SELECTION, sprintRunsDetail: "full" as const };
    expect(setTemplateCharts({}, "individual", value).individual).toMatchObject({ sprintRunsDetail: "full" });
    expect(setTemplateCharts({}, "team", value).team).not.toHaveProperty("sprintRunsDetail");
  });
});
