import { prisma } from "@/lib/db";

const AUTO_ASSIGN_KEY = "scheduler.autoAssign";

/**
 * Whether the scheduled pipeline may hand out unassigned work on its own.
 *
 * Off until a manager turns it on. The pipeline used to assign everything it
 * could reach every hour with no way to stop it, which nobody had asked for:
 * a job left open on purpose was taken within the hour, and half the schedule
 * went to demo accounts that looked like available cleaners. Assigning people
 * to work is a decision the team should opt into, so the absence of a setting
 * means no.
 *
 * This only gates the scheduled run. A manager pressing "Run scheduler now"
 * has asked for it by pressing the button.
 */
export async function isAutoAssignEnabled(): Promise<boolean> {
  const row = await prisma.setting.findUnique({ where: { key: AUTO_ASSIGN_KEY } });
  return row?.value === true;
}

export async function setAutoAssignEnabled(enabled: boolean): Promise<void> {
  await prisma.setting.upsert({
    where: { key: AUTO_ASSIGN_KEY },
    create: { key: AUTO_ASSIGN_KEY, value: enabled },
    update: { value: enabled },
  });
}
