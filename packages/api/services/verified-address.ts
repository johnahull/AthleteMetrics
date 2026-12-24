/**
 * Which address a person has proven to control (AM-FEAT-038). users.isEmailVerified belongs to the account and says
 * nothing about its other addresses, so it is not proof of an address. The proof is the record of what was sent to it.
 * An accepted invitation is no proof either: whoever invites can see most links. The confirm link of an evaluation
 * request is one: it goes to the mailbox only.
 */

import { and, eq, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import { db } from "../db";
import { emailVerificationTokens, evaluationRequests, parentalConsents, users } from "@shared/schema";

const is = (column: unknown, address: string): SQL => sql`lower(trim(${column})) = ${address}`;

/**
 * users.isEmailVerified for an UPDATE that writes emails: a new primary address (emails[0]) must be verified again,
 * the same one (letter case and outer spaces aside) keeps the value. Every write of users.emails must set it.
 */
export const verifiedAfterEmailChange = (emails: readonly string[] | null | undefined): SQL<boolean> =>
  sql<boolean>`(${users.isEmailVerified} AND lower(trim(${users.emails}[1])) IS NOT DISTINCT FROM lower(trim(${emails?.[0] ?? null}::text)))`;

/** The account still has the address, and redeemed an emailed link for it or signed in with Google or Apple with it */
const accountProves = (address: string) => and(
  isNull(users.deletedAt),
  sql`${address} IN (SELECT lower(trim(e)) FROM unnest(${users.emails}) e)`,
  or(
    // An adult who asked for themself. What a parent confirmed proves nothing about the athlete's account.
    sql`EXISTS (SELECT 1 FROM ${evaluationRequests} WHERE ${evaluationRequests.athleteId} = ${users.id} AND ${evaluationRequests.parentFirstName} IS NULL
      AND ${evaluationRequests.confirmedAt} IS NOT NULL AND ${is(evaluationRequests.contactEmail, address)})`,
    sql`EXISTS (SELECT 1 FROM ${emailVerificationTokens} WHERE ${emailVerificationTokens.userId} = ${users.id} AND ${emailVerificationTokens.isUsed} AND ${is(emailVerificationTokens.email, address)})`,
    and(eq(users.oauthEmailVerified, true), is(users.oauthEmail, address)),
  ),
);

/**
 * The first of these addresses that is verified. userId: it must be the account's own proof. parentOf: any account that
 * proves it, or the consent or the evaluation request that was confirmed from that mailbox for this child.
 */
export async function firstVerifiedAddress(
  emails: string[],
  by: { userId: string } | { parentOf: string },
  executor: Pick<typeof db, "select"> = db,
): Promise<string | undefined> {
  for (const email of emails) {
    const address = email.trim().toLowerCase();
    const [account] = await executor.select({ id: users.id }).from(users)
      .where(and("userId" in by ? eq(users.id, by.userId) : undefined, accountProves(address))).limit(1);
    if (account) return email;
    if ("parentOf" in by) {
      const [consent] = await executor.select({ id: parentalConsents.id }).from(parentalConsents)
        .where(and(eq(parentalConsents.athleteUserId, by.parentOf), isNotNull(parentalConsents.confirmedAt), is(parentalConsents.parentEmail, address))).limit(1);
      if (consent) return email;
      const [request] = await executor.select({ id: evaluationRequests.id }).from(evaluationRequests)
        .where(and(eq(evaluationRequests.athleteId, by.parentOf), isNotNull(evaluationRequests.confirmedAt), is(evaluationRequests.contactEmail, address))).limit(1);
      if (request) return email;
    }
  }
  return undefined;
}
