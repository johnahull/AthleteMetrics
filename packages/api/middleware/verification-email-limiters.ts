import type { Request } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { shouldSkipRateLimiting } from '../utils/rate-limit-utils';

// A verification email goes to whatever address the account claims, which can be a stranger's: a limit per account, and
// one per address for somebody with several accounts.
const verificationEmailLimit = {
  windowMs: 60 * 60 * 1000,
  limit: 5,
  message: { success: false, message: 'Too many verification emails, please try again in an hour' },
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req: Request) => shouldSkipRateLimiting(req, 'auth'),
};
export const verificationEmailPerAccount = rateLimit({
  ...verificationEmailLimit,
  keyGenerator: (req) => req.session?.user?.id ?? ipKeyGenerator(req.ip ?? 'unknown'),
});
/** Set res.locals.verificationEmail to the address first */
export const verificationEmailPerAddress = rateLimit({
  ...verificationEmailLimit,
  keyGenerator: (_req, res) => res.locals.verificationEmail.trim().toLowerCase(),
});
