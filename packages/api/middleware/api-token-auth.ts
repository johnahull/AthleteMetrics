/**
 * Bearer API token authentication (AM-FEAT-036)
 *
 * Sets req.user (session-user shape, never a site admin) and req.apiToken. Every failure answers the same 401, so a
 * caller cannot tell an unknown token from a revoked, expired or no-longer-allowed one.
 */

import type { Request, Response, NextFunction } from "express";
import { authenticateApiToken, parseBearerToken } from "../services/api-token-service";
import type { ApiToken } from "@shared/schema";

declare global {
  namespace Express {
    interface Request {
      apiToken?: ApiToken;
    }
  }
}

const UNAUTHORIZED = { message: "Invalid or missing API token" };

export async function requireApiToken(req: Request, res: Response, next: NextFunction) {
  const raw = parseBearerToken(req.get("authorization"));
  if (!raw) return res.status(401).json(UNAUTHORIZED);
  try {
    const authenticated = await authenticateApiToken(raw);
    if (!authenticated) return res.status(401).json(UNAUTHORIZED);
    req.user = authenticated.user as Express.User;
    req.apiToken = authenticated.token;
    next();
  } catch (error) {
    console.error("API token authentication error:", error);
    res.status(500).json({ message: "Authentication failed" });
  }
}
