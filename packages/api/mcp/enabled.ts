import type { Request, Response, NextFunction } from "express";

/** The server-wide MCP switch: everything a token can reach answers 404 unless MCP_ENABLED=true */
export const requireMcpEnabled = (_req: Request, res: Response, next: NextFunction) =>
  process.env.MCP_ENABLED === "true" ? next() : res.status(404).json({ message: "Not found" });
