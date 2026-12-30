/**
 * Writes to user_teams that keep every stint: a closed row is history and is never reopened or removed.
 * No unique index on active rows yet, so anything that may insert one locks the user row first
 * (before any team or membership lock: merges take the user lock first).
 */
import { and, eq } from 'drizzle-orm';
import { userTeams, users, type UserTeam } from '@shared/schema';

export async function lockUserForTeams(tx: any, userId: string): Promise<void> {
  await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('no key update');
}

/** The active membership, or a new row. Call inside a transaction that holds lockUserForTeams. */
export async function joinTeam(tx: any, userId: string, teamId: string): Promise<UserTeam> {
  const [active] = await tx.select().from(userTeams)
    .where(and(eq(userTeams.userId, userId), eq(userTeams.teamId, teamId), eq(userTeams.isActive, true)));
  if (active) return active;
  const [created] = await tx.insert(userTeams).values({ userId, teamId, joinedAt: new Date(), isActive: true }).returning();
  return created;
}

/**
 * Move every membership of one account to another. Where both are active on a team, the target's row stays,
 * with the earlier join date. Returns the number of rows moved. The caller locks both users.
 */
export async function mergeTeamMemberships(tx: any, sourceUserId: string, targetUserId: string): Promise<number> {
  // Locked: removing and archiving do not take the user lock
  const source: UserTeam[] = await tx.select().from(userTeams).where(eq(userTeams.userId, sourceUserId)).for('update');
  const target: UserTeam[] = await tx.select().from(userTeams)
    .where(and(eq(userTeams.userId, targetUserId), eq(userTeams.isActive, true))).for('update');
  const activeByTeam = new Map(target.map((row) => [row.teamId, row]));

  let moved = 0;
  for (const row of source) {
    const kept = row.isActive ? activeByTeam.get(row.teamId) : undefined;
    if (kept) {
      await tx.update(userTeams)
        .set({ joinedAt: row.joinedAt < kept.joinedAt ? row.joinedAt : kept.joinedAt, season: kept.season ?? row.season })
        .where(eq(userTeams.id, kept.id));
      await tx.delete(userTeams).where(eq(userTeams.id, row.id));
    } else {
      await tx.update(userTeams).set({ userId: targetUserId }).where(eq(userTeams.id, row.id));
      moved++;
      if (row.isActive) activeByTeam.set(row.teamId, row);
    }
  }
  return moved;
}
