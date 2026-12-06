/**
 * Standalone job runner — the same pipeline the /api/cron endpoint drives,
 * for deployments that prefer a worker process or a system cron entry over an
 * HTTP trigger.
 *
 *   npm run worker              # run every step once
 *   npm run worker -- hostaway  # run one step
 *
 * Steps: hostaway, deepclean, schedule, calendar
 */

// First, so .env is loaded before anything reads process.env.
import "../src/lib/load-env";

import { env } from "../src/lib/env";
import { runCalendarSync } from "../src/lib/integrations/google-calendar";
import { runDeepCleanGeneration } from "../src/lib/jobs/deep-clean";
import { runHostawaySync } from "../src/lib/jobs/hostaway-sync";
import { runAutoScheduler } from "../src/lib/scheduler";
import { isAutoAssignEnabled } from "../src/lib/settings";
import { prisma } from "../src/lib/db";

type Step = {
  label: string;
  run: () => Promise<unknown>;
  /** `named` is true when the step was asked for by name on the command line. */
  enabled: (named: boolean) => boolean | Promise<boolean>;
  /** Why the step was skipped, when it isn't a missing integration. */
  skipped?: string;
};

const STEPS: Record<string, Step> =
  {
    hostaway: {
      label: "Hostaway reservation sync",
      run: () => runHostawaySync(),
      enabled: () => env.hostaway.enabled,
    },
    deepclean: {
      label: "Monthly deep-clean generation",
      run: () => runDeepCleanGeneration(),
      enabled: () => true,
    },
    schedule: {
      label: "Auto-assign unassigned work",
      run: () => runAutoScheduler({ daysAhead: 14 }),
      // Naming the step is a person asking for it; the setting governs the
      // unattended run only.
      enabled: (named) => named || isAutoAssignEnabled(),
      skipped: "skipped, auto-assign is switched off in Settings",
    },
    calendar: {
      label: "Google Calendar push",
      run: () => runCalendarSync(),
      enabled: () => env.google.enabled,
    },
  };

async function main() {
  const requested = process.argv.slice(2).filter((arg) => !arg.startsWith("-"));
  const order = requested.length ? requested : Object.keys(STEPS);

  let failures = 0;

  for (const name of order) {
    const step = STEPS[name];
    if (!step) {
      console.error(`Unknown step "${name}". Known steps: ${Object.keys(STEPS).join(", ")}`);
      failures += 1;
      continue;
    }

    if (!(await step.enabled(requested.length > 0))) {
      console.log(`⊘ ${step.label} — ${step.skipped ?? "skipped, integration not configured"}`);
      continue;
    }

    process.stdout.write(`▸ ${step.label}… `);
    try {
      const result = await step.run();
      console.log("done");
      console.log(`  ${JSON.stringify(result)}`);
    } catch (error) {
      failures += 1;
      console.log("FAILED");
      console.error(`  ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  await prisma.$disconnect();
  process.exit(failures ? 1 : 0);
}

void main();
