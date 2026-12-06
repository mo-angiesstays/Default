import { prisma } from "@/lib/db";
import { syncPropertyCalendar } from "@/lib/integrations/google-calendar";

/**
 * Filter for any query that lists work for people to look at or act on.
 *
 * An archived property keeps every task it ever had — nothing is cancelled or
 * deleted, so restoring it puts the board back exactly as it was — but while it
 * is archived its work is out of sight: off the task board, the dashboard, the
 * calendar, the scheduler's reckoning of who is busy. Spread this into the
 * `where` of a task query to get that.
 */
export const AT_LIVE_PROPERTY = { property: { active: true } } as const;

/**
 * Archives or restores a property and brings its calendar events into line.
 *
 * Archiving is how a property is switched off without losing it: the Hostaway
 * import matches on the listing id and leaves this flag alone, so an archived
 * property stays archived instead of reappearing as new on the next sync.
 */
export async function setPropertyArchived(id: string, archived: boolean) {
  const property = await prisma.property.update({
    where: { id },
    data: { active: !archived },
  });

  // Flag the tasks whose calendar events are now wrong: on archive, the ones
  // that have an event to take down; on restore, the open ones that need theirs
  // put back.
  await prisma.task.updateMany({
    where: archived
      ? {
          propertyId: id,
          googleEventId: { not: null },
          status: { notIn: ["COMPLETED", "VERIFIED"] },
        }
      : {
          propertyId: id,
          scheduledStart: { not: null },
          status: { notIn: ["COMPLETED", "VERIFIED", "CANCELLED"] },
        },
    data: { googleSyncedAt: null },
  });

  const calendar = await syncPropertyCalendar(id);
  return { property, calendar };
}
