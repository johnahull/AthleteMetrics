import type { Request, Response, NextFunction } from "express";

export const errorHandler = (err: any, _req: Request, res: Response, _next: NextFunction) => {
  const status = err.status || err.statusCode || 500;

  // Always log full error details server-side for debugging
  console.error(`[${status}] Application error:`, {
    message: err.message,
    stack: err.stack,
    path: _req.path,
    method: _req.method
  });

  // CRITICAL: Check if headers already sent to prevent ERR_HTTP_HEADERS_SENT
  // This can happen when async middleware/handlers throw errors after response
  if (res.headersSent) {
    // Response already sent, just log and return - don't throw in production
    if (process.env.NODE_ENV !== 'production') {
      throw err;
    }
    return;
  }

  // In production, sanitize ALL error messages to prevent information disclosure
  let message = err.message || "Internal Server Error";
  if (process.env.NODE_ENV === 'production') {
    const safeMessages: Record<number, string> = {
      400: 'Bad Request',
      401: 'Unauthorized',
      403: 'Forbidden',
      404: 'Not Found',
      409: 'Conflict',
      422: 'Validation Error',
      429: 'Too Many Requests',
      500: 'Internal Server Error',
      503: 'Service Unavailable'
    };
    message = safeMessages[status] || 'Internal Server Error';
  }

  res.status(status).json({ message });

  // In development, also throw for easier debugging
  if (process.env.NODE_ENV !== 'production') {
    throw err;
  }
};
