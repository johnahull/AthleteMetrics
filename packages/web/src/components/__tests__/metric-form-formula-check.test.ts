import { describe, it, expect } from "vitest";
import { toFormulaCheck } from "../metric-form-dialog";

describe("toFormulaCheck", () => {
  it("shows which metrics the server found, and why it refused", () => {
    expect(toFormulaCheck({ valid: true, errors: [], referencedMetrics: ["VERTICAL_JUMP"] }).dependentMetrics)
      .toEqual(["VERTICAL_JUMP"]);
    expect(toFormulaCheck({ valid: false, errors: ["Unknown metric: X"], referencedMetrics: [] }).error)
      .toBe("Unknown metric: X");
  });
});
