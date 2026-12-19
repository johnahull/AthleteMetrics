import { storage } from "../storage";
import type { ApiToken } from "@shared/schema";
import type { SessionUser } from "../utils/auth-helpers";

export interface McpContext {
  user: SessionUser;
  token: ApiToken;
  ipAddress?: string;
  userAgent?: string;
}

/** One audit row per token call (user, token, tool, athlete, organization; never free text). Never fails the call. */
export async function recordMcpCall(ctx: McpContext, tool: string, scope: { athleteId?: string; organizationId?: string }): Promise<void> {
  await storage.createAuditLog({
    userId: ctx.user.id,
    action: "mcp_tool_call",
    resourceType: "user", // an allowed audit resource type; the tool name is in details
    resourceId: ctx.user.id,
    details: JSON.stringify({ tool, tokenId: ctx.token.id, athleteId: scope.athleteId ?? null, organizationId: scope.organizationId ?? null }),
    ipAddress: ctx.ipAddress ?? null,
    userAgent: ctx.userAgent ?? null,
  }).catch((error: unknown) => console.error("MCP audit log failed:", error));
}
