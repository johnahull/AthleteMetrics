import { z } from "zod";

/**
 * zod 4 words a missing field "Invalid input: expected string, received undefined"; zod 3 said "Required".
 * Clients and tests see these messages, so keep the old text. Everything else keeps zod's default message.
 */
z.config({
  customError: (issue) =>
    issue.code === "invalid_type" && issue.input === undefined ? "Required" : undefined,
});
