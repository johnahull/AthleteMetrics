/**
 * Personal API tokens (AM-FEAT-036)
 *
 * A token is `am_pat_` + 32 random bytes (base64url). Only its SHA-256 hash is stored (hashToken); the secret is
 * returned once, by createApiToken. A token acts as its user and never as more: authenticateApiToken re-checks on every
 * request that the user is active and still a coach / org admin of an active organization, and the session-shaped user it
 * builds is never a site admin.
 */

import crypto from "crypto";
import { isPlaceholderEmail } from "@shared/email-utils";
import { and, eq, exists, gt, isNull, inArray, lt, or, sql } from "drizzle-orm";
import { db } from "../db";
import { storage } from "../storage";
import { AuthService } from "./auth-service";
import { hashToken } from "../lib/token-hash";
export { revokeAllApiTokensForUser } from "../lib/api-token-revocation";
import { apiTokens, users, userOrganizations, type ApiToken, type ApiTokenScope } from "@shared/schema";

export const API_TOKEN_PREFIX = "am_pat_";
/** lastUsedAt is written at most this often per token, so a busy agent does not cause a write per request */
const LAST_USED_WRITE_INTERVAL_MS = 60_000;

const authService = new AuthService();

export type PublicApiToken = Omit<ApiToken, "tokenHash">;

export function toPublicApiToken(row: ApiToken): PublicApiToken {
  const { tokenHash: _tokenHash, ...rest } = row;
  return rest;
}

export function generateApiToken(): { token: string; tokenHash: string; tokenPrefix: string } {
  const token = `${API_TOKEN_PREFIX}${crypto.randomBytes(32).toString("base64url")}`;
  // The 8 characters after the shared "am_pat_": enough to tell a user's tokens apart, never enough to use one
  return { token, tokenHash: hashToken(token), tokenPrefix: token.slice(API_TOKEN_PREFIX.length, API_TOKEN_PREFIX.length + 8) };
}

/** The token from an `Authorization: Bearer ...` header, or null when it is absent or not shaped like ours */
export function parseBearerToken(header: string | undefined): string | null {
  const match = /^bearer (am_pat_[A-Za-z0-9_-]{20,100})$/i.exec(header ?? "");
  return match ? match[1] : null;
}

/** True when the user is a coach or org admin of at least one active organization (site-admin status does not count) */
export async function hasWriterMembership(userId: string): Promise<boolean> {
  const memberships = (await storage.getUserOrganizations(userId)) ?? [];
  return memberships.some((m) => (m.role === "coach" || m.role === "org_admin") && m.organization?.isActive === true);
}

/** The password changed between the check and the insert: the caller must start over */
export class ApiTokenPasswordChangedError extends Error {}

export async function createApiToken(
  userId: string,
  input: { name: string; scope: ApiTokenScope; expiresInDays: number },
  /** The password hash the caller verified; the token is refused when the stored hash is no longer this one */
  verifiedPasswordHash?: string,
): Promise<{ token: string; apiToken: PublicApiToken }> {
  const generated = generateApiToken();
  return db.transaction(async (tx) => {
    if (verifiedPasswordHash !== undefined) {
      // Row lock: a concurrent password write (which also revokes tokens) waits for this insert or runs first
      const [current] = await tx.select({ password: users.password }).from(users).where(eq(users.id, userId)).for("update");
      if (!current || current.password !== verifiedPasswordHash) throw new ApiTokenPasswordChangedError();
    }
    const [row] = await tx.insert(apiTokens).values({
      userId,
      name: input.name,
      tokenHash: generated.tokenHash,
      tokenPrefix: generated.tokenPrefix,
      scope: input.scope,
      expiresAt: new Date(Date.now() + input.expiresInDays * 86_400_000),
    }).returning();
    return { token: generated.token, apiToken: toPublicApiToken(row) };
  });
}

export async function listActiveTokensForUser(userId: string): Promise<PublicApiToken[]> {
  const rows = await db.select().from(apiTokens)
    .where(and(eq(apiTokens.userId, userId), isNull(apiTokens.revokedAt), gt(apiTokens.expiresAt, new Date())));
  return rows.map(toPublicApiToken);
}

/** True when a token was revoked. userId: only that user's token (the owner's own revoke). */
export async function revokeApiToken(id: string, userId?: string): Promise<boolean> {
  const conditions = [eq(apiTokens.id, id), isNull(apiTokens.revokedAt)];
  if (userId) conditions.push(eq(apiTokens.userId, userId));
  const revoked = await db.update(apiTokens).set({ revokedAt: new Date() }).where(and(...conditions)).returning({ id: apiTokens.id });
  return revoked.length > 0;
}

/** Active tokens of the users who are coach or org admin of the organization, with the owner's name */
export async function listOrganizationTokens(organizationId: string) {
  const rows = await db.select({ token: apiTokens, ownerName: users.fullName })
    .from(apiTokens)
    .innerJoin(users, eq(users.id, apiTokens.userId))
    .innerJoin(userOrganizations, and(
      eq(userOrganizations.userId, apiTokens.userId),
      eq(userOrganizations.organizationId, organizationId),
      inArray(userOrganizations.role, ["coach", "org_admin"]),
    ))
    .where(and(isNull(apiTokens.revokedAt), gt(apiTokens.expiresAt, new Date())));
  return rows.map(({ token, ownerName }) => ({ ...toPublicApiToken(token), ownerName }));
}

/** Revoke a token that belongs to a coach / org admin of the organization. A token covers all its owner's organizations. */
export async function revokeOrganizationToken(organizationId: string, tokenId: string): Promise<boolean> {
  // One conditional UPDATE: the membership check and the revoke cannot drift apart
  const revoked = await db.update(apiTokens).set({ revokedAt: new Date() })
    .where(and(
      eq(apiTokens.id, tokenId),
      isNull(apiTokens.revokedAt),
      exists(db.select({ one: sql`1` }).from(userOrganizations).where(and(
        eq(userOrganizations.userId, apiTokens.userId),
        eq(userOrganizations.organizationId, organizationId),
        inArray(userOrganizations.role, ["coach", "org_admin"]),
      ))),
    ))
    .returning({ id: apiTokens.id });
  return revoked.length > 0;
}

export interface AuthenticatedApiToken {
  token: ApiToken;
  user: {
    id: string; username: string; email: string; firstName: string; lastName: string; role: string;
    isSiteAdmin: false; primaryOrganizationId?: string; emailVerified: boolean;
  };
}

/** The token's user, or null for an unknown, revoked or expired token or a user who may no longer hold one */
export async function authenticateApiToken(rawToken: string): Promise<AuthenticatedApiToken | null> {
  const [token] = await db.select().from(apiTokens)
    .where(and(eq(apiTokens.tokenHash, hashToken(rawToken)), isNull(apiTokens.revokedAt), gt(apiTokens.expiresAt, new Date())));
  if (!token) return null;

  const user = await storage.getUser(token.userId);
  if (!user || user.isActive === false) return null;
  if (!(await hasWriterMembership(user.id))) return null;

  if (!token.lastUsedAt || Date.now() - token.lastUsedAt.getTime() >= LAST_USED_WRITE_INTERVAL_MS) {
    // The staleness test is in the WHERE clause too, so concurrent requests write once
    const now = new Date();
    token.lastUsedAt = now;
    await db.update(apiTokens).set({ lastUsedAt: now }).where(and(
      eq(apiTokens.id, token.id),
      or(isNull(apiTokens.lastUsedAt), lt(apiTokens.lastUsedAt, new Date(now.getTime() - LAST_USED_WRITE_INTERVAL_MS))),
    ));
  }

  const context = await authService.determineUserRoleAndContext({ ...user, isSiteAdmin: false });
  return {
    token,
    user: {
      id: user.id,
      username: user.username,
      firstName: user.firstName,
      lastName: user.lastName,
      email: user.emails?.find((address) => !isPlaceholderEmail(address)) || `${user.username}@temp.local`,
      role: context.role,
      isSiteAdmin: false,
      primaryOrganizationId: context.primaryOrganizationId,
      emailVerified: user.isEmailVerified === true,
    },
  };
}
