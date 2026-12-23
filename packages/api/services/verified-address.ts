/**
 * Which address a person has proven to control (AM-FEAT-038). users.isEmailVerified belongs to the account and stays
 * true when the address changes, so it is not proof of an address. The proof is the record of what was sent to it.
 */

import { and, eq, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import { db } from "../db";
import { emailVerificationTokens, invitations, parentalConsents, users } from "@shared/schema";

const is = (column: unknown, address: string): SQL => sql`lower(trim(${column})) = ${address}`;

/** The account still has the address, and redeemed an emailed link for it or signed in with Google or Apple with it */
const accountProves = (address: string) => and(
  isNull(users.deletedAt),
  sql`${address} IN (SELECT lower(trim(e)) FROM unnest(${users.emails}) e)`,
  or(
    sql`EXISTS (SELECT 1 FROM ${emailVerificationTokens} WHERE ${emailVerificationTokens.userId} = ${users.id} AND ${emailVerificationTokens.isUsed} AND ${is(emailVerificationTokens.email, address)})`,
    and(eq(users.oauthEmailVerified, true), is(users.oauthEmail, address)),
    // An accepted parent invitation verifies the account only when its link went to the mailbox alone (PR #926)
    and(eq(users.isEmailVerified, true), sql`EXISTS (SELECT 1 FROM ${invitations} WHERE ${invitations.acceptedBy} = ${users.id}
      AND ${invitations.role} = 'parent' AND ${invitations.emailSent} AND ${is(invitations.email, address)})`),
  ),
);

/**
 * The first of these addresses that is verified. userId: it must be the account's own proof. parentOf: any account that
 * proves it, or the consent that was confirmed from that mailbox for this child.
 */
export async function firstVerifiedAddress(emails: string[], by: { userId: string } | { parentOf: string }): Promise<string | undefined> {
  for (const email of emails) {
    const address = email.trim().toLowerCase();
    const [account] = await db.select({ id: users.id }).from(users)
      .where(and("userId" in by ? eq(users.id, by.userId) : undefined, accountProves(address))).limit(1);
    if (account) return email;
    if ("parentOf" in by) {
      const [consent] = await db.select({ id: parentalConsents.id }).from(parentalConsents)
        .where(and(eq(parentalConsents.athleteUserId, by.parentOf), isNotNull(parentalConsents.confirmedAt), is(parentalConsents.parentEmail, address))).limit(1);
      if (consent) return email;
    }
  }
  return undefined;
}
