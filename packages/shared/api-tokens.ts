/**
 * Personal API token request schema (AM-FEAT-036). Shared by the route and the web form.
 */
import { z } from "zod";
import { API_TOKEN_SCOPES } from "./schema/tables/api-tokens";

export const API_TOKEN_EXPIRY_DAYS = [30, 90, 365] as const;

export const apiTokenCreateSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(100),
  // read unless write is chosen on purpose: a prompt-injected agent with a read token can leak but not change data
  scope: z.enum(API_TOKEN_SCOPES).default("read"),
  expiresInDays: z.union([z.literal(30), z.literal(90), z.literal(365)]).default(90),
  // Tokens bypass MFA and the lockout, so creating one proves knowledge of the password again
  password: z.string().min(1, "Password is required"),
}).strict();

export type ApiTokenCreateInput = z.infer<typeof apiTokenCreateSchema>;
