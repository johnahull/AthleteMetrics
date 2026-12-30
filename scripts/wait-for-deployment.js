#!/usr/bin/env node

/**
 * Wait for Railway deployment to reach a stable state
 * Polls deployment status instead of using fixed sleep duration
 *
 * Usage: node scripts/wait-for-deployment.js
 *
 * Required environment variables:
 * - RAILWAY_TOKEN: Railway API token
 * - RAILWAY_SERVICE_ID: Service ID to monitor
 *
 * Optional environment variables:
 * - DEPLOYMENT_ID: ID of the deployment that `railway up` started; the script waits for exactly that one
 * - PREVIOUS_DEPLOYMENT_ID: ID of the deployment running before this deploy; used when DEPLOYMENT_ID is unknown,
 *   so the old build is never reported as the result
 * - DEPLOYMENT_POLL_INTERVAL: Seconds between status checks (default: 5)
 * - DEPLOYMENT_TIMEOUT: Maximum seconds to wait (default: 300)
 */

import { spawn } from 'child_process';
import { parseDeploymentList, findDeployment, deploymentOutcome } from './lib/deploy-checks.js';

const POLL_INTERVAL = parseInt(process.env.DEPLOYMENT_POLL_INTERVAL || '5', 10) * 1000;
const TIMEOUT = parseInt(process.env.DEPLOYMENT_TIMEOUT || '300', 10) * 1000;
const RAILWAY_SERVICE_ID = process.env.RAILWAY_SERVICE_ID;
const DEPLOYMENT_ID = process.env.DEPLOYMENT_ID || '';
const PREVIOUS_DEPLOYMENT_ID = process.env.PREVIOUS_DEPLOYMENT_ID || '';
const MAX_BUFFER_SIZE = 1024 * 1024; // 1MB limit to prevent memory exhaustion

/**
 * Sanitize output to prevent command injection via control characters
 * Removes ANSI escape sequences, OSC sequences, control characters, and normalizes Unicode
 *
 * Security considerations:
 * - ANSI CSI sequences: \x1B[ followed by parameters and command letter
 * - ANSI OSC sequences: \x1B] followed by params and \x07 or \x1B\\ terminator
 * - Control chars: 0x00-0x1F (except \n, \t), 0x7F-0x9F
 * - Carriage returns: Can be used to overwrite terminal output
 * - Unicode normalization: Prevent homoglyph attacks
 */
function sanitizeOutput(str) {
  if (!str) return '';

  // Remove ANSI CSI escape sequences (color codes, cursor control, etc.)
  // Pattern: ESC [ <parameters> <command letter>
  str = str.replace(/\x1B\[[0-9;]*[a-zA-Z]/g, '');

  // Remove ANSI OSC (Operating System Command) sequences
  // Pattern: ESC ] <params> (terminated by BEL \x07 or ESC \)
  str = str.replace(/\x1B\].*?(?:\x07|\x1B\\)/g, '');

  // Remove other ANSI sequences: ESC followed by any character
  str = str.replace(/\x1B./g, '');

  // Remove carriage returns (can overwrite previous output)
  str = str.replace(/\r/g, '');

  // Remove control characters (0x00-0x1F, 0x7F-0x9F) except newlines and tabs
  str = str.replace(/[\x00-\x08\x0B-\x0C\x0E-\x1F\x7F-\x9F]/g, '');

  // Unicode normalization to NFC (Canonical Composition)
  // Prevents homoglyph attacks and ensures consistent representation
  return str.normalize('NFC');
}

if (!RAILWAY_SERVICE_ID) {
  console.error('❌ RAILWAY_SERVICE_ID environment variable is required');
  process.exit(1);
}

if (!process.env.RAILWAY_TOKEN) {
  console.error('❌ RAILWAY_TOKEN environment variable is required');
  process.exit(1);
}

/**
 * Verify Railway CLI is installed
 */
function checkRailwayCLI() {
  return new Promise((resolve, reject) => {
    const proc = spawn('railway', ['--version'], {
      stdio: ['pipe', 'pipe', 'pipe']
    });

    proc.on('close', (code) => {
      if (code !== 0) {
        reject(new Error('Railway CLI not found. Install with: npm install -g @railway/cli'));
      } else {
        resolve();
      }
    });

    proc.on('error', (err) => {
      reject(new Error('Railway CLI not found. Install with: npm install -g @railway/cli'));
    });
  });
}

/**
 * Execute Railway CLI command and parse JSON output
 */
async function railwayCommand(args) {
  return new Promise((resolve, reject) => {
    const proc = spawn('railway', args, {
      env: { ...process.env },
      stdio: ['pipe', 'pipe', 'pipe']
    });

    let stdout = '';
    let stderr = '';
    let stdoutTruncated = false;
    let stderrTruncated = false;

    proc.stdout.on('data', (data) => {
      if (stdout.length < MAX_BUFFER_SIZE) {
        stdout += data.toString();
      } else if (!stdoutTruncated) {
        stdoutTruncated = true;
        console.warn('⚠️  stdout buffer limit reached, output truncated');
      }
    });

    proc.stderr.on('data', (data) => {
      if (stderr.length < MAX_BUFFER_SIZE) {
        stderr += data.toString();
      } else if (!stderrTruncated) {
        stderrTruncated = true;
        console.warn('⚠️  stderr buffer limit reached, output truncated');
      }
    });

    proc.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`Railway CLI exited with code ${code}: ${sanitizeOutput(stderr)}`));
      } else {
        // Fail fast if buffer was truncated - JSON may be corrupt
        if (stdoutTruncated || stderrTruncated) {
          reject(new Error('Railway CLI output exceeded buffer limit (1MB). This may indicate an issue with the Railway CLI or deployment. Cannot safely parse potentially corrupt JSON.'));
          return;
        }

        // Check for empty output before parsing
        if (!stdout || stdout.trim().length === 0) {
          reject(new Error(`Railway CLI returned empty output. stderr: ${sanitizeOutput(stderr)}`));
          return;
        }

        try {
          resolve(JSON.parse(stdout));
        } catch (err) {
          // Include partial stdout for debugging (sanitized)
          const preview = stdout.length > 200 ? stdout.substring(0, 200) + '...' : stdout;
          reject(new Error(`Failed to parse Railway CLI output: ${sanitizeOutput(err.message)}\nOutput preview: ${sanitizeOutput(preview)}`));
        }
      }
    });
  });
}

/**
 * Get the status of the deployment started by this run, or null while Railway has not registered it yet.
 * A project token cannot call `railway whoami`, so authentication problems surface here instead.
 */
async function getNewDeploymentStatus() {
  try {
    const deployments = parseDeploymentList(await railwayCommand([
      'deployment',
      'list',
      '--service',
      RAILWAY_SERVICE_ID,
      '--json'
    ]));

    const deployment = findDeployment(deployments, { id: DEPLOYMENT_ID, previousId: PREVIOUS_DEPLOYMENT_ID });
    return deployment && {
      id: deployment.id,
      status: deployment.status,
      createdAt: deployment.createdAt
    };
  } catch (error) {
    throw new Error(`Failed to get deployment status: ${error.message}`);
  }
}

/**
 * Wait for deployment to reach SUCCESS or FAILED state
 */
async function waitForDeployment() {
  // Verify Railway CLI is installed before proceeding
  console.log('🔍 Checking Railway CLI installation...');
  await checkRailwayCLI();
  console.log('✅ Railway CLI found');

  // Initial delay to allow Railway API to register the new deployment
  // Without this, we may poll the previous deployment instead of the new one
  const INITIAL_DELAY = 10000; // 10 seconds
  console.log(`⏸️  Initial delay: ${INITIAL_DELAY / 1000}s (waiting for Railway to register new deployment)`);
  await new Promise(resolve => setTimeout(resolve, INITIAL_DELAY));

  console.log('⏳ Waiting for Railway deployment to complete...');
  console.log(`   Poll interval: ${POLL_INTERVAL / 1000}s`);
  console.log(`   Timeout: ${TIMEOUT / 1000}s`);

  const startTime = Date.now();
  let lastStatus = null;
  let consecutiveErrors = 0;
  let trackedDeploymentId = null;
  const MAX_CONSECUTIVE_ERRORS = 5;

  while (Date.now() - startTime < TIMEOUT) {
    try {
      const deployment = await getNewDeploymentStatus();

      if (!deployment) {
        consecutiveErrors = 0;
        console.log('   New deployment not registered yet, waiting...');
        await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL));
        continue;
      }

      // Track the first deployment ID we see to ensure we monitor the correct one
      if (!trackedDeploymentId) {
        trackedDeploymentId = deployment.id;
        console.log(`🎯 Tracking deployment: ${trackedDeploymentId}`);
      } else if (deployment.id !== trackedDeploymentId) {
        // Only possible without DEPLOYMENT_ID: another deployment started while we waited
        console.error(`❌ Deployment ID changed! Was ${trackedDeploymentId}, now ${deployment.id}`);
        console.error('   Another deployment replaced the one we were waiting for');
        return 1;
      }

      // Reset consecutive error counter on successful status check
      consecutiveErrors = 0;

      if (deployment.status !== lastStatus) {
        console.log(`📊 Deployment ${deployment.id} status: ${deployment.status}`);
        lastStatus = deployment.status;
      }

      // Terminal states
      const outcome = deploymentOutcome(deployment.status);
      if (outcome === 'success') {
        console.log('✅ Deployment completed successfully');
        return 0;
      }

      if (outcome === 'failed') {
        console.error(`❌ Deployment ${deployment.status.toLowerCase()}`);
        return 1;
      }

      // In-progress states: BUILDING, DEPLOYING, INITIALIZING
      // Keep polling
      await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL));

    } catch (error) {
      consecutiveErrors++;
      console.error(`⚠️  Error checking deployment status: ${error.message}`);

      if (consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
        console.error(`❌ ${MAX_CONSECUTIVE_ERRORS} consecutive API errors - failing fast`);
        console.error('   This may indicate Railway CLI authentication or network issues');
        return 1;
      }

      console.log(`   Retrying in ${POLL_INTERVAL / 1000}s... (attempt ${consecutiveErrors}/${MAX_CONSECUTIVE_ERRORS})`);
      await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL));
    }
  }

  // Timeout reached
  console.error(`❌ Deployment timeout after ${TIMEOUT / 1000}s`);
  console.error('   Last status:', lastStatus || 'unknown');
  console.error('   Railway does not stop the build: it may still go live without the health check and smoke tests.');
  console.error('   Check the Railway dashboard and the /api/health endpoint of that environment before anything else.');
  return 1;
}

// Run the script
waitForDeployment()
  .then(exitCode => process.exit(exitCode))
  .catch(error => {
    console.error('❌ Fatal error:', error.message);
    process.exit(1);
  });
