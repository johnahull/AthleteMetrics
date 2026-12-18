/**
 * Revoke API tokens (AM-FEAT-036). A leaf module (db and schema only) so storage.updateUser can call it without an
 * import cycle through api-token-service.
 */
import { and, eq, isNull } from "drizzle-orm";
import { db } from "../db";
import { apiTokens } from "@shared/schema";

export type Executor = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

/** executor: pass the transaction when this belongs to a password write, so both commit or neither does */
export async function revokeAllApiTokensForUser(userId: string, executor: Executor = db): Promise<void> {
  await executor.update(apiTokens).set({ revokedAt: new Date() })
    .where(and(eq(apiTokens.userId, userId), isNull(apiTokens.revokedAt)));
}
