/**
 * Which address a person has proven to control (AM-FEAT-038). users.isEmailVerified belongs to the account and says
 * nothing about its other addresses, so it is not proof of an address. The proof is the record of what was sent to it.
 * An accepted invitation is no proof either: whoever invites can see most links. The confirm link of an evaluation
 * request and the accepted link of a coach's invitation to one are: they go to the mailbox only.
 */

import { and, eq, exists, inArray, isNotNull, isNull, ne, notExists, or, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "../db";
import { emailVerificationTokens, evaluationRequests, parentalConsents, parentAthleteLinks, userOrganizations, users } from "@shared/schema";
import { birthYearProvesAge } from "@shared/coppa-utils";
import { isAdultOn, todayIn } from "@shared/session-athletes";

/** Lowercase without outer spaces: a value, or a column that always holds it so */
type Address = string | AnyColumn;
const is = (column: unknown, address: Address): SQL => sql`lower(trim(${column})) = ${address}`;

/**
 * users.isEmailVerified for an UPDATE that writes emails: a new primary address (emails[0]) must be verified again,
 * the same one (letter case and outer spaces aside) keeps the value. Every write of users.emails must set it.
 */
export const verifiedAfterEmailChange = (emails: readonly string[] | null | undefined): SQL<boolean> =>
  sql<boolean>`(${users.isEmailVerified} AND lower(trim(${users.emails}[1])) IS NOT DISTINCT FROM lower(trim(${emails?.[0] ?? null}::text)))`;

/** Its own name, because the address can be a column of evaluation_requests in the outer query */
const proof = alias(evaluationRequests, "proof");
/** The evaluation request of this athlete was confirmed from that mailbox */
const requestProves = (athleteId: string | AnyColumn, address: Address) =>
  and(eq(proof.athleteId, athleteId), isNotNull(proof.confirmedAt), eq(proof.contactEmail, address));

/** The account still has the address, and redeemed an emailed link for it or signed in with Google or Apple with it */
const accountProves = (address: Address) => and(
  isNull(users.deletedAt),
  sql`${address} IN (SELECT lower(trim(e)) FROM unnest(${users.emails}) e)`,
  or(
    // An adult who asked for themself. What a parent confirmed proves nothing about the athlete's account.
    exists(db.select({ id: proof.id }).from(proof).where(and(requestProves(users.id, address), isNull(proof.parentFirstName)))),
    sql`EXISTS (SELECT 1 FROM ${emailVerificationTokens} WHERE ${emailVerificationTokens.userId} = ${users.id} AND ${emailVerificationTokens.isUsed} AND ${is(emailVerificationTokens.email, address)})`,
    and(eq(users.oauthEmailVerified, true), is(users.oauthEmail, address)),
  ),
);

/** The consent for this child was confirmed from that mailbox */
const consentProves = (athleteId: string, address: Address) =>
  and(eq(parentalConsents.athleteUserId, athleteId), isNotNull(parentalConsents.confirmedAt), is(parentalConsents.parentEmail, address));

/**
 * The address (a column of the outer query) is proven by the athlete's own account, the account of a linked parent, or a
 * confirmed consent or evaluation request of the athlete, on any of the athlete's accounts. Unlike parentOf below, the proof of
 * an unrelated account does not count.
 */
export const provenByFamilyOf = (athleteIds: string[], address: AnyColumn) => or(...athleteIds.map((athleteId) => or(
  exists(db.select({ id: users.id }).from(users).where(and(
    or(
      eq(users.id, athleteId),
      inArray(users.id, db.select({ id: parentAthleteLinks.parentUserId }).from(parentAthleteLinks)
        .where(and(eq(parentAthleteLinks.athleteUserId, athleteId), eq(parentAthleteLinks.isActive, true)))),
    ),
    accountProves(address),
  ))),
  exists(db.select({ id: parentalConsents.id }).from(parentalConsents).where(consentProves(athleteId, address))),
  exists(db.select({ id: proof.id }).from(proof).where(requestProves(athleteId, address))),
)));

/**
 * An account that can be the parent's proves the address. A teammate or sibling can share the family address, so never one
 * that is or may be a minor's, or that is or was the child of a parent link: known age decides; without it, an account
 * linked as the parent of this athlete, or one that nothing shows to be an athlete's (a parent account has no birth date).
 */
async function provenByParentAccount(executor: Pick<typeof db, "select">, athleteId: string, address: string): Promise<boolean> {
  const accounts = await executor.select({
    birthDate: users.birthDate, birthYear: users.birthYear, isMinor: users.isMinor,
    isLinked: sql<boolean>`${exists(db.select({ id: parentAthleteLinks.id }).from(parentAthleteLinks)
      .where(and(eq(parentAthleteLinks.parentUserId, users.id), eq(parentAthleteLinks.athleteUserId, athleteId), eq(parentAthleteLinks.isActive, true))))}`,
    maybeAthlete: sql<boolean>`${or(
      isNotNull(users.parentEmail),
      exists(db.select({ id: userOrganizations.id }).from(userOrganizations).where(and(eq(userOrganizations.userId, users.id), eq(userOrganizations.role, "athlete")))),
    )}`,
  }).from(users).where(and(
    ne(users.id, athleteId), accountProves(address),
    notExists(db.select({ id: parentAthleteLinks.id }).from(parentAthleteLinks).where(eq(parentAthleteLinks.athleteUserId, users.id))),
  ));
  return accounts.some(({ birthDate, birthYear, isMinor, isLinked, maybeAthlete }) =>
    birthDate ? isAdultOn({ birthDate, coachSetGroup: null }, todayIn("UTC"))
      : !isMinor && (birthYear !== null ? birthYearProvesAge(birthYear, 18) : isLinked || !maybeAthlete));
}

/**
 * The first of these addresses that is verified. userId: it must be the account's own proof. parentOf: any account that
 * proves it, or the consent or the evaluation request that was confirmed from that mailbox for this child. notByAthlete:
 * only what a parent proved counts, not the account of the athlete or of another minor, or a request the athlete made.
 */
export async function firstVerifiedAddress(
  emails: string[],
  by: { userId: string } | { parentOf: string; notByAthlete?: boolean },
  executor: Pick<typeof db, "select"> = db,
): Promise<string | undefined> {
  for (const email of emails) {
    const address = email.trim().toLowerCase();
    const parentOnly = "parentOf" in by && by.notByAthlete;
    if (parentOnly) {
      if (await provenByParentAccount(executor, by.parentOf, address)) return email;
    } else {
      const [account] = await executor.select({ id: users.id }).from(users)
        .where(and("userId" in by ? eq(users.id, by.userId) : undefined, accountProves(address))).limit(1);
      if (account) return email;
    }
    if ("parentOf" in by) {
      const [consent] = await executor.select({ id: parentalConsents.id }).from(parentalConsents)
        .where(consentProves(by.parentOf, address)).limit(1);
      if (consent) return email;
      const [request] = await executor.select({ id: proof.id }).from(proof)
        .where(and(requestProves(by.parentOf, address), parentOnly ? isNotNull(proof.parentFirstName) : undefined)).limit(1);
      if (request) return email;
    }
  }
  return undefined;
}
