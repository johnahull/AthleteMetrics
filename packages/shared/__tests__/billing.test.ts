import { describe, it, expect } from "vitest";
import { shownSubscriptionStatus, type SubscriptionStatusRow } from "../billing";
import { billingSubscriptionStatusEnum } from "../schema/enums";

const JAN_12 = new Date("2027-01-12T18:00:00Z");
const MAR_1 = new Date("2027-03-01T18:00:00Z");
const row = (status: SubscriptionStatusRow["status"], over: Partial<SubscriptionStatusRow> = {}): SubscriptionStatusRow =>
  ({ status, collectionPaused: false, cancelAt: null, endedAt: null, ...over });
const staff = (...rows: SubscriptionStatusRow[]) => shownSubscriptionStatus(rows, "staff");
const payer = (...rows: SubscriptionStatusRow[]) => shownSubscriptionStatus(rows, "payer");

describe("shownSubscriptionStatus, one subscription (T2)", () => {
  it("shows every Stripe status as agreed", () => {
    const shown = Object.fromEntries(billingSubscriptionStatusEnum.map((s) => [s, [staff(row(s))?.status, payer(row(s))?.status]]));
    expect(shown).toEqual({
      active: ["active", "active"],
      trialing: ["active", "active"],
      paused: ["paused", "paused"],
      past_due: ["past_due", "past_due"],
      unpaid: ["past_due", "past_due"],
      canceled: ["ended", "ended"],
      incomplete: [undefined, "incomplete"],
      incomplete_expired: [undefined, undefined],
    });
  });

  it.each(["active", "trialing"] as const)("%s with an end scheduled is active with that date", (status) => {
    expect(staff(row(status))).toEqual({ status: "active", date: null });
    expect(staff(row(status, { cancelAt: JAN_12 }))).toEqual({ status: "active", date: JAN_12 });
  });

  it("active with paused collection is paused, also with an end scheduled; past due stays past due", () => {
    expect(staff(row("active", { collectionPaused: true, cancelAt: JAN_12 }))).toEqual({ status: "paused", date: null });
    expect(staff(row("past_due", { collectionPaused: true, cancelAt: JAN_12 }))).toEqual({ status: "past_due", date: null });
  });

  // T2 names only `active` with paused collection: a paused trial stays active
  it("a trial with paused collection is still active", () => {
    expect(staff(row("trialing", { collectionPaused: true }))).toEqual({ status: "active", date: null });
  });

  it("an ended subscription has the day it ended, not the day that was planned", () => {
    expect(staff(row("canceled", { cancelAt: MAR_1, endedAt: JAN_12 }))).toEqual({ status: "ended", date: JAN_12 });
  });

  it("no subscription is null", () => {
    expect(staff()).toBeNull();
    expect(payer()).toBeNull();
  });
});

describe("shownSubscriptionStatus, several subscriptions (T3)", () => {
  it("the best status wins, whatever the order of the rows", () => {
    const worstFirst = [row("incomplete_expired"), row("incomplete"), row("canceled", { endedAt: JAN_12 }), row("paused"), row("unpaid"), row("trialing")];
    for (const [count, status] of [[6, "active"], [5, "past_due"], [4, "paused"], [3, "ended"], [2, "incomplete"], [1, undefined]] as const) {
      const rows = worstFirst.slice(0, count);
      expect(payer(...rows)?.status).toBe(status);
      expect(payer(...rows.reverse())?.status).toBe(status);
    }
  });

  it("one active subscription that goes on hides the end of another; otherwise the last end counts", () => {
    const [early, late, open] = [row("active", { cancelAt: JAN_12 }), row("active", { cancelAt: MAR_1 }), row("active")];
    for (const rows of [[early, open], [open, early]]) expect(staff(...rows)).toEqual({ status: "active", date: null });
    for (const rows of [[early, late], [late, early]]) expect(staff(...rows)).toEqual({ status: "active", date: MAR_1 });
  });

  it("of several ended ones, the last end counts, and one without a date does not hide it", () => {
    const [early, late, unknown] = [row("canceled", { endedAt: JAN_12 }), row("canceled", { endedAt: MAR_1 }), row("canceled")];
    for (const rows of [[early, late, unknown], [unknown, late, early]]) expect(staff(...rows)).toEqual({ status: "ended", date: MAR_1 });
  });
});
