import { DateTime } from "luxon";
import { prisma } from "@/lib/db";
import { forbidden, notFound } from "@/lib/api";
import type { SessionUser } from "@/lib/auth";
import { onTask } from "@/lib/task-people";

/**
 * Property inventory: the list of things that should be in a house, and the
 * monthly walk-through where a cleaner marks each one as there or missing.
 */

/** "2026-12" for the month it is right now at the property. */
export function inventoryPeriod(zone: string, at: Date = new Date()): string {
  const local = DateTime.fromJSDate(at).setZone(zone);
  return (local.isValid ? local : DateTime.fromJSDate(at).toUTC()).toFormat("yyyy-LL");
}

/** "December 2026" for a period string. */
export function periodLabel(period: string): string {
  const parsed = DateTime.fromFormat(period, "yyyy-LL");
  return parsed.isValid ? parsed.toFormat("LLLL yyyy") : period;
}

/**
 * Managers see every property's inventory. Anybody else sees it only for a
 * property they have a job at, which is what lets a cleaner do the check
 * without opening the whole property list to them.
 */
export async function requireInventoryAccess(user: SessionUser, propertyId: string) {
  const property = await prisma.property.findUnique({
    where: { id: propertyId },
    select: { id: true, name: true, timezone: true },
  });
  if (!property) throw notFound("No such property");
  if (user.role === "MANAGER") return property;

  const job = await prisma.task.findFirst({
    where: { propertyId, status: { not: "CANCELLED" }, ...onTask(user.id) },
    select: { id: true },
  });
  if (!job) throw forbidden();
  return property;
}

export const CHECK_SUMMARY_SELECT = {
  id: true,
  period: true,
  notes: true,
  itemCount: true,
  missingCount: true,
  createdAt: true,
  taskId: true,
  checkedBy: { select: { id: true, name: true } },
  lines: {
    where: { status: "MISSING" as const },
    orderBy: [{ room: "asc" as const }, { name: "asc" as const }],
    select: { id: true, room: true, name: true, quantity: true, note: true },
  },
};
