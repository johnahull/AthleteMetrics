import type { BillingSubscription } from "./schema/tables/billing";

/** Stripe subscription billing (AM-FEAT-039) */

export type SubscriptionStatusRow = Pick<BillingSubscription, "status" | "collectionPaused" | "cancelAt" | "endedAt">;

/** Best first: with several subscriptions, the first one here that an athlete has is shown (T3) */
const BEST_FIRST = ["active", "past_due", "paused", "ended", "incomplete"] as const;

export interface ShownSubscriptionStatus {
  status: (typeof BEST_FIRST)[number];
  /** active: the scheduled end, NULL when it goes on. ended: when it ended. Otherwise NULL. */
  date: Date | null;
}

function shownStatus({ status, collectionPaused, cancelAt, endedAt }: SubscriptionStatusRow): ShownSubscriptionStatus | null {
  switch (status) {
    case "active":
      return collectionPaused ? { status: "paused", date: null } : { status: "active", date: cancelAt };
    case "trialing":
      return { status: "active", date: cancelAt };
    case "paused":
      return { status: "paused", date: null };
    case "past_due":
    case "unpaid":
      return { status: "past_due", date: null };
    case "canceled":
      return { status: "ended", date: endedAt };
    case "incomplete":
      return { status: "incomplete", date: null };
    case "incomplete_expired":
      return null;
  }
}

/** The one status to show for an athlete's subscriptions (T2, T3); null: nothing to show. Only the payer sees "incomplete". */
export function shownSubscriptionStatus(rows: SubscriptionStatusRow[], viewer: "staff" | "payer"): ShownSubscriptionStatus | null {
  // No scheduled end is later than any end; an ended one without a date is earlier than any
  const time = ({ status, date }: ShownSubscriptionStatus) => date?.getTime() ?? (status === "active" ? Infinity : -Infinity);
  let best: ShownSubscriptionStatus | null = null;
  for (const row of rows) {
    const shown = shownStatus(row);
    if (!shown || (shown.status === "incomplete" && viewer === "staff")) continue;
    const rank = best ? BEST_FIRST.indexOf(shown.status) - BEST_FIRST.indexOf(best.status) : -1;
    if (rank < 0 || (rank === 0 && time(shown) > time(best!))) best = shown;
  }
  return best;
}
