/**
 * Personal API tokens (AM-FEAT-036)
 *
 * apiTokens: a bearer token a coach / org admin creates for an AI agent (MCP). It acts as its user and never as more.
 * Only the SHA-256 hash is stored; the secret is shown once at creation. CASCADE on user delete (deleteUser and
 * hardDeleteUser remove those rows). The SQL migration (0196) must match this definition exactly.
 */

import { sql } from "drizzle-orm";
import { pgTable, text, varchar, timestamp, index } from "drizzle-orm/pg-core";
import { users } from "./core";

export const API_TOKEN_SCOPES = ["read", "read_write"] as const;
export type ApiTokenScope = (typeof API_TOKEN_SCOPES)[number];

export const apiTokens = pgTable("api_tokens", {
  id: varchar("id", { length: 36 }).primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id", { length: 36 }).notNull().references(() => users.id, { onDelete: "cascade" }),
  name: varchar("name", { length: 100 }).notNull(),
  tokenHash: varchar("token_hash", { length: 64 }).notNull().unique(),
  // First 8 characters of the token ("am_pat_x"): lets the owner tell tokens apart; never enough to use one
  tokenPrefix: varchar("token_prefix", { length: 8 }).notNull(),
  scope: text("scope", { enum: API_TOKEN_SCOPES }).default("read").notNull(),
  lastUsedAt: timestamp("last_used_at"),
  expiresAt: timestamp("expires_at").notNull(),
  revokedAt: timestamp("revoked_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  userIdx: index("api_tokens_user_idx").on(table.userId),
}));

export type ApiToken = typeof apiTokens.$inferSelect;
export type InsertApiToken = typeof apiTokens.$inferInsert;
