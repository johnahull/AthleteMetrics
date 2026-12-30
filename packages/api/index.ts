import express, { type Request } from "express";
import "@shared/zod-config";
import { registerRoutes } from "./routes";
import { registerHealthRoutes } from "./routes/health-routes";
import { errorHandler } from "./middleware/error-handler";
import { log } from "./utils/logger.js";
import { shutdownSecurityStore } from "./middleware/organization-type-security";
import { shutdownAuditLogQueue } from "./middleware/organization-type-middleware";
import { startWellnessDigestJob, stopWellnessDigestJob } from "./jobs/wellness-digest-job";
import { startWellnessScheduledJob, stopWellnessScheduledJob } from "./jobs/wellness-scheduled-job";
import { startCoppaTokenCleanupJob, stopCoppaTokenCleanupJob } from "./jobs/coppa-token-cleanup";
import { startSessionEmailJob, stopSessionEmailJob } from "./jobs/session-email-job";
import { startEvaluationRequestJob, stopEvaluationRequestJob } from "./jobs/evaluation-request-job";
import { registerProcessSafetyHandlers } from "./lib/process-safety";
import { validateEnvOrExit, DEFAULT_NODE_ENV } from "./config/env";

// Default NODE_ENV to production for security (fail-secure approach)
// Production mode ensures: error sanitization, rate limiting, secure cookies
// This is safer than failing or defaulting to development mode
if (!process.env.NODE_ENV) {
  process.env.NODE_ENV = DEFAULT_NODE_ENV;
  console.warn('⚠️  NODE_ENV not set, defaulting to production for security');
  console.warn('   Set NODE_ENV=development explicitly for local development');
}

// Validate all required environment configuration once, at startup. This folds
// in the SESSION_SECRET length/entropy/production rules and fails fast (with a
// readable report) on any misconfiguration. The returned config is also cached
// for typed retrieval elsewhere via getEnv(). See packages/api/config/env.ts.
validateEnvOrExit();

const app = express();

// Trust proxy when running behind a proxy (like in Replit environment)
app.set('trust proxy', 1);

// PDF export routes (POST /api/reports/:id/pdf and POST /api/public/reports/:token/pdf)
// accept large chart-image payloads and mount their own higher-limit JSON parser.
// Skip the default 100kb global parser for them so it does not 413 before the
// route-level parser runs. All other routes keep the small default limit.
const defaultJsonParser = express.json();
// Only the two known PDF-export endpoints get the large route-level parser.
// Match them explicitly (prefix + `/pdf` suffix) rather than any path ending in
// `/pdf`, so a future POST route ending in `/pdf` can't silently inherit the
// 15 MB limit by skipping the 100kb default.
const isLargePdfUpload = (req: Request) =>
  req.method === 'POST' &&
  req.path.endsWith('/pdf') &&
  (req.path.startsWith('/api/reports/') || req.path.startsWith('/api/public/reports/'));
app.use((req, res, next) =>
  isLargePdfUpload(req) ? next() : defaultJsonParser(req, res, next),
);
app.use(express.urlencoded({ extended: false }));

registerHealthRoutes(app);

app.use((req, res, next) => {
  const start = Date.now();
  const path = req.path;
  let capturedJsonResponse: Record<string, any> | undefined = undefined;

  const originalResJson = res.json;
  res.json = function (bodyJson, ...args) {
    capturedJsonResponse = bodyJson;
    return originalResJson.apply(res, [bodyJson, ...args]);
  };

  res.on("finish", () => {
    const duration = Date.now() - start;
    if (path.startsWith("/api")) {
      let logLine = `${req.method} ${path} ${res.statusCode} in ${duration}ms`;
      // The answer to a cancel link holds a child's name
      if (capturedJsonResponse && !path.toLowerCase().startsWith("/api/public/session-cancel")) {
        logLine += ` :: ${JSON.stringify(capturedJsonResponse)}`;
      }

      if (logLine.length > 80) {
        logLine = logLine.slice(0, 79) + "…";
      }

      log(logLine);
    }
  });

  next();
});

// Graceful shutdown handler - defined early so process.on can be registered immediately
let shutdownHandler: ((signal: string) => Promise<void>) | null = null;

// Register signal handlers immediately (before server starts)
process.on('SIGTERM', () => shutdownHandler?.('SIGTERM'));
process.on('SIGINT', () => shutdownHandler?.('SIGINT'));

// Register process-safety handlers: log unhandled rejections (keep serving) and
// gracefully shut down on uncaught exceptions instead of dying silently.
registerProcessSafetyHandlers({
  log: (message) => console.error(message),
  onFatal: () => {
    if (shutdownHandler) {
      shutdownHandler('uncaughtException');
    } else {
      // The crash happened during startup, before the graceful-shutdown handler
      // was wired up. Exit non-zero so the platform restarts a clean process
      // instead of leaving a half-initialized one running (health checks would
      // otherwise fail indefinitely without a restart).
      process.exit(1);
    }
  },
});

(async () => {
  const server = await registerRoutes(app);

  app.use(errorHandler);

  // importantly only setup vite in development and after
  // setting up all the other routes so the catch-all route
  // doesn't interfere with the other routes
  if (app.get("env") === "development") {
    try {
      const { setupVite } = await import("./vite.js");
      await setupVite(app, server);
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error);
      log(`Failed to setup Vite dev server: ${errorMsg}`, "express");
      if (error instanceof Error && error.stack) {
        console.error(error.stack);
      }
      throw error;
    }
  } else {
    try {
      const { serveStatic } = await import("./vite.js");
      serveStatic(app);
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error);
      log(`Failed to setup static file server: ${errorMsg}`, "express");
      if (error instanceof Error && error.stack) {
        console.error(error.stack);
      }
      throw error;
    }
  }

  // ALWAYS serve the app on the port specified in the environment variable PORT
  // Other ports are firewalled. Default to 5000 if not specified.
  // this serves both the API and the client.
  // It is the only port that is not firewalled.
  //
  // Note: reusePort option not needed - this application runs as a single process.
  // For load balancing, use external load balancers (Nginx, cloud ALB/NLB, K8s services)
  // rather than Node.js clustering. reusePort is only useful for multiple processes
  // binding to the same port on the same machine (Linux only).
  const port = parseInt(process.env.PORT || '5000', 10);
  server.listen(port, "0.0.0.0", async () => {
    log(`serving on port ${port}`);

    // Warm up metric config cache for optimal performance
    try {
      const { db } = await import('./db');
      const { getDerivedMetricCalculator } = await import('./services/derived-metric-calculator');
      const calculator = getDerivedMetricCalculator(db);
      await calculator.warmupCache();
    } catch (error) {
      console.error('Failed to warmup metric config cache:', error);
    }

    // Start wellness digest scheduled job after server is ready (only if VAPID configured)
    try {
      const { db } = await import('./db');

      // Check if VAPID keys are configured before starting push notification job
      if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
        startWellnessDigestJob(db);
      } else {
        console.warn('⚠️ Wellness digest job disabled - VAPID keys not configured');
      }

      // Start scheduled wellness request job (processes one-time + recurring schedules)
      startWellnessScheduledJob(db);
    } catch (error) {
      console.error('Failed to start wellness jobs:', error);
    }

    // Start COPPA consent token expiry cleanup job
    try {
      startCoppaTokenCleanupJob();
    } catch (error) {
      console.error('Failed to start COPPA token cleanup job:', error);
    }

    // Start sending queued session emails
    try {
      startSessionEmailJob();
    } catch (error) {
      console.error('Failed to start session email job:', error);
    }

    // Start expiring and deleting evaluation requests
    try {
      startEvaluationRequestJob();
    } catch (error) {
      console.error('Failed to start evaluation request job:', error);
    }
  });

  // Assign the graceful shutdown implementation - properly close database connections on process termination
  shutdownHandler = async (signal: string) => {
    log(`${signal} received, starting graceful shutdown`);

    server.close(async () => {
      log('HTTP server closed');

      try {
        // Stop scheduled jobs
        stopWellnessDigestJob();
        stopWellnessScheduledJob();
        stopCoppaTokenCleanupJob();
        stopEvaluationRequestJob();
        await stopSessionEmailJob();
        log('Scheduled jobs stopped');

        // Shutdown organization type singletons to prevent memory leaks
        shutdownSecurityStore();
        shutdownAuditLogQueue();
        log('Organization type services cleaned up');

        const { closeDatabase } = await import('./db.js');
        await closeDatabase();
        log('Database connections closed');
        process.exit(0);
      } catch (error) {
        console.error('Error during shutdown:', error);
        process.exit(1);
      }
    });

    // Force exit after 30 seconds if graceful shutdown fails
    setTimeout(() => {
      console.error('Forced shutdown after timeout');
      process.exit(1);
    }, 30000);
  };
})();
