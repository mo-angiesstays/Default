import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";

/**
 * Who is on a job.
 *
 * A job has one lead (Task.assigneeId) and any number of helpers. A duo clean
 * is a lead plus one helper. The lead exists so that "whose job is this" keeps
 * a single answer for the scheduler and the reports; for everything a person
 * does on the day — seeing the job, ticking the checklist, adding photos,
 * clocking in, getting the calendar invite — a helper is treated the same.
 */

/** Most people a single job can carry, lead included. */
export const MAX_PEOPLE_ON_TASK = 6;

/** Where-clause for "this person is on the job", as lead or as helper. */
export function onTask(userId: string): Prisma.TaskWhereInput {
  return { OR: [{ assigneeId: userId }, { helpers: { some: { userId } } }] };
}

/** Include fragment that brings the helpers back in the order they were added. */
export const HELPERS_INCLUDE = {
  orderBy: { createdAt: "asc" },
  select: { user: { select: { id: true, name: true, avatarColor: true } } },
} satisfies Prisma.Task$helpersArgs;

export async function isOnTask(
  task: { id: string; assigneeId: string | null },
  userId: string,
): Promise<boolean> {
  if (task.assigneeId === userId) return true;
  const helper = await prisma.taskHelper.findUnique({
    where: { taskId_userId: { taskId: task.id, userId } },
    select: { userId: true },
  });
  return Boolean(helper);
}

/** Lead first, then helpers in the order they were added. */
export async function peopleOnTask(task: {
  id: string;
  assigneeId: string | null;
}): Promise<string[]> {
  const helpers = await prisma.taskHelper.findMany({
    where: { taskId: task.id },
    orderBy: { createdAt: "asc" },
    select: { userId: true },
  });
  return [
    ...new Set(
      [task.assigneeId, ...helpers.map((h) => h.userId)].filter((id): id is string =>
        Boolean(id),
      ),
    ),
  ];
}

/** "Amy Percifield + Linda Reinbold", or null when nobody is on the job. */
export function peopleLabel(
  lead: { name: string } | null | undefined,
  helpers: { user: { name: string } }[] | undefined,
): string | null {
  const names = [lead?.name, ...(helpers ?? []).map((h) => h.user.name)].filter(Boolean);
  return names.length ? names.join(" + ") : null;
}
