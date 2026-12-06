import { handler, ok, requireManager } from "@/lib/api";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { isAutoAssignEnabled } from "@/lib/settings";

export const dynamic = "force-dynamic";

export const GET = handler(async () => {
  await requireManager();

  const [
    recentRuns,
    linkedProperties,
    unlinkedProperties,
    archivedProperties,
    pendingCalendar,
    autoAssign,
  ] = await Promise.all([
    prisma.jobRun.findMany({ orderBy: { startedAt: "desc" }, take: 20 }),
    prisma.property.count({ where: { hostawayListingId: { not: null }, active: true } }),
    prisma.property.count({ where: { hostawayListingId: null, active: true } }),
    prisma.property.count({ where: { active: false } }),
    prisma.task.count({
      where: {
        scheduledStart: { not: null },
        status: { notIn: ["COMPLETED", "VERIFIED", "CANCELLED"] },
        googleEventId: null,
        property: { active: true },
      },
    }),
    isAutoAssignEnabled(),
  ]);

  return ok({
    hostaway: {
      configured: env.hostaway.enabled,
      baseUrl: env.hostaway.baseUrl,
      linkedProperties,
      unlinkedProperties,
      archivedProperties,
    },
    google: {
      configured: env.google.enabled,
      calendarId: env.google.calendarId,
      impersonating: env.google.impersonateUser || null,
      // Without delegation the events are created but nobody gets invited.
      canInviteAttendees: Boolean(env.google.impersonateUser),
      pendingCalendar,
    },
    scheduler: { autoAssign },
    ai: { configured: env.anthropic.enabled, model: env.anthropic.model },
    cron: { configured: Boolean(env.cronSecret) },
    appUrl: env.appUrl,
    recentRuns,
  });
});
