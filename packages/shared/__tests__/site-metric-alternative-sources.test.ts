/**
 * Site metric admin schemas must keep calculationConfig.alternativeSources: zod strips unknown keys and the PATCH
 * replaces calculationConfig wholesale, so a schema without it would silently turn the TOP_SPEED_MPH feature
 * (fastest of FLY10_TIME and FLY10_TIME_RI30) off when an admin saves the metric.
 */
import { describe, it, expect } from "vitest";
import { insertSiteMetricSchema, updateSiteMetricSchema } from "../schema-original";
import { withAlternativeSources } from "../derived-sources";

const config = {
  dateMatchStrategy: "same_date",
  maxDateDifference: 7,
  missingSourceBehavior: "skip",
  alternativeSources: { FLY10_TIME: ["FLY10_TIME_RI30"] },
} as const;
const derived = { isDerived: true, formula: "10/fly10_time*2.045", dependentMetrics: ["FLY10_TIME"] };

describe("site metric schemas: alternativeSources", () => {
  it("update keeps alternativeSources", () => {
    const r = updateSiteMetricSchema.parse({ ...derived, calculationConfig: config });
    expect(r.calculationConfig?.alternativeSources).toEqual({ FLY10_TIME: ["FLY10_TIME_RI30"] });
  });

  it("insert keeps alternativeSources", () => {
    const r = insertSiteMetricSchema.parse({ code: "X_SPEED", label: "X", ...derived, calculationConfig: config });
    expect(r.calculationConfig?.alternativeSources).toEqual({ FLY10_TIME: ["FLY10_TIME_RI30"] });
  });

  it("rejects it with a strategy other than plain same_date", () => {
    for (const calculationConfig of [
      { ...config, dateMatchStrategy: "closest" },
      { ...config, sourceSelection: "latest_event" },
      { ...config, anchorMetric: "FLY10_TIME" },
    ]) {
      expect(updateSiteMetricSchema.safeParse({ ...derived, calculationConfig }).success).toBe(false);
    }
  });

  it("rejects a key that is not one of dependentMetrics", () => {
    const r = updateSiteMetricSchema.safeParse({ ...derived, dependentMetrics: ["WEIGHT_LBS"], calculationConfig: config });
    expect(r.success).toBe(false);
  });

  it("rejects a code that is both a key and an alternative of another key", () => {
    const calculationConfig = { ...config, alternativeSources: { FLY10_TIME: ["FLY10_TIME_RI30"], FLY10_TIME_RI30: ["FLY10_TIME_RI15"] } };
    const r = updateSiteMetricSchema.safeParse({ ...derived, dependentMetrics: ["FLY10_TIME", "FLY10_TIME_RI30"], calculationConfig });
    expect(r.success).toBe(false);
  });

  it("an alternatives list may not be empty", () => {
    const calculationConfig = { ...config, alternativeSources: { FLY10_TIME: [] } };
    expect(updateSiteMetricSchema.safeParse({ ...derived, calculationConfig }).success).toBe(false);
  });
});

describe("withAlternativeSources", () => {
  it("adds the alternative codes after the dependents, once, whatever the case", () => {
    expect(withAlternativeSources(["fly10_time"], config)).toEqual(["fly10_time", "FLY10_TIME_RI30"]);
    expect(withAlternativeSources(["FLY10_TIME", "FLY10_TIME_RI30"], config)).toEqual(["FLY10_TIME", "FLY10_TIME_RI30"]);
  });

  it("leaves the list alone without alternativeSources", () => {
    expect(withAlternativeSources(["A", "B"], { dateMatchStrategy: "same_date", missingSourceBehavior: "skip" })).toEqual(["A", "B"]);
    expect(withAlternativeSources(["A"], null)).toEqual(["A"]);
    expect(withAlternativeSources(["A"], undefined)).toEqual(["A"]);
  });
});
