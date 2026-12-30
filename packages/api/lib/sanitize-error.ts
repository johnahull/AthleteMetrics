/**
 * Error text a route may send to the client: outside production the real message, in production only a message that
 * contains (string) or matches (RegExp) one of `safe`, otherwise the fallback.
 */
export function createErrorSanitizer(safe: Array<string | RegExp>) {
  return (error: unknown, fallback: string): string => {
    if (!(error instanceof Error)) return fallback;
    if (process.env.NODE_ENV !== 'production') return error.message;
    return safe.some(s => typeof s === 'string' ? error.message.includes(s) : s.test(error.message)) ? error.message : fallback;
  };
}
