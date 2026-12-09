import { handler, notFound, ok, parsePatch, requireManager, requireUser } from "@/lib/api";
import { prisma } from "@/lib/db";
import { HELPERS_INCLUDE } from "@/lib/task-people";
import { setPropertyArchived } from "@/lib/properties";
import { updatePropertySchema } from "@/lib/validation";

export const dynamic = "force-dynamic";
// Archiving or restoring walks the property's calendar events one by one.
export const maxDuration = 300;

type Context = { params: Promise<{ id: string }> };

export const GET = handler(async (_request: Request, context: Context) => {
  await requireUser();
  const { id } = await context.params;

  const property = await prisma.property.findUnique({
    where: { id },
    include: {
      assignments: {
        include: { user: { select: { id: true, name: true, role: true, avatarColor: true } } },
        orderBy: { priority: "asc" },
      },
      checklistTemplates: {
        where: { active: true },
        select: { id: true, name: true, type: true, _count: { select: { items: true } } },
      },
      issues: {
        where: { status: { not: "RESOLVED" } },
        orderBy: [{ severity: "desc" }, { createdAt: "asc" }],
        include: { reportedBy: { select: { id: true, name: true } } },
      },
      schedulingRules: { where: { active: true } },
    },
  });
  if (!property) throw notFound("No such property");

  const [upcomingTasks, nextReservations] = await Promise.all([
    prisma.task.findMany({
      where: { propertyId: id, status: { notIn: ["COMPLETED", "VERIFIED", "CANCELLED"] } },
      orderBy: { scheduledStart: "asc" },
      take: 20,
      include: {
        assignee: { select: { id: true, name: true, avatarColor: true } },
        helpers: HELPERS_INCLUDE,
      },
    }),
    prisma.reservation.findMany({
      where: { propertyId: id, checkOut: { gte: new Date() }, status: { notIn: ["CANCELLED"] } },
      orderBy: { checkIn: "asc" },
      take: 10,
    }),
  ]);

  return ok({ property, upcomingTasks, nextReservations });
});

export const PATCH = handler(async (request: Request, context: Context) => {
  await requireManager();
  const { id } = await context.params;
  const { active, ...input } = await parsePatch(request, updatePropertySchema);

  const current = await prisma.property.findUnique({ where: { id }, select: { active: true } });
  if (!current) throw notFound("No such property");

  let property = await prisma.property.update({
    where: { id },
    data: {
      ...input,
      hostawayListingId:
        input.hostawayListingId === undefined ? undefined : input.hostawayListingId || null,
    },
  });

  // Archiving and restoring have to tidy the calendar too, so they go through
  // one place instead of being just another field on the form.
  if (active !== undefined && active !== current.active) {
    ({ property } = await setPropertyArchived(id, !active));
  }
  return ok({ property });
});

export const DELETE = handler(async (_request: Request, context: Context) => {
  await requireManager();
  const { id } = await context.params;
  // Archive instead of deleting so the task history survives.
  await setPropertyArchived(id, true);
  return ok({ ok: true });
});
