import { z } from "zod";
import { badRequest, forbidden, handler, notFound, ok, parseBody, requireUser } from "@/lib/api";
import { prisma } from "@/lib/db";
import { isOnTask } from "@/lib/task-people";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string; itemId: string }> };

/**
 * A whole room photographed from every angle by two people fits in this; past
 * it something has gone wrong on the client.
 */
const MAX_PHOTOS = 100;

const schema = z.object({
  completed: z.boolean().optional(),
  notes: z.string().nullish(),
  /** Replaces the item's photos with exactly this list. */
  photoUrls: z.array(z.string().min(1)).max(MAX_PHOTOS).optional(),
  /**
   * Adds one photo to whatever is there. This is what an upload finishing on
   * its own sends (the offline queue, hours later): it cannot know what else
   * has been attached since, so it must not send a whole list.
   */
  addPhotoUrl: z.string().min(1).optional(),
  /**
   * Takes one photo off, leaving the rest. Two people can be adding photos to
   * the same item on a duo clean, so the page removes by name instead of
   * sending back the list it happens to be looking at.
   */
  removePhotoUrl: z.string().min(1).optional(),
  /** The old single-photo field, still sent by a page loaded before the update. */
  photoUrl: z.string().nullish(),
});

export const PATCH = handler(async (request: Request, context: Context) => {
  const viewer = await requireUser();
  const { id, itemId } = await context.params;
  const input = await parseBody(request, schema);

  const item = await prisma.taskChecklistItem.findFirst({
    where: { id: itemId, taskId: id },
    include: { task: { select: { id: true, assigneeId: true, status: true } } },
  });
  if (!item) throw notFound("That checklist item isn't on this task");

  if (viewer.role !== "MANAGER" && !(await isOnTask(item.task, viewer.id))) {
    throw forbidden("That task isn't assigned to you");
  }

  const data: Record<string, unknown> = {};
  if (input.notes !== undefined) data.notes = input.notes;

  // photoUrl is always the first of photoUrls; the two are written together.
  let photos: string[] | undefined;
  if (input.photoUrls !== undefined) photos = [...new Set(input.photoUrls)];
  else if (input.photoUrl !== undefined) photos = input.photoUrl ? [input.photoUrl] : [];
  if (photos !== undefined) {
    data.photoUrls = photos;
    data.photoUrl = photos[0] ?? null;
  } else if (input.addPhotoUrl && !item.photoUrls.includes(input.addPhotoUrl)) {
    if (item.photoUrls.length >= MAX_PHOTOS) {
      throw badRequest(`This item already has the maximum of ${MAX_PHOTOS} photos`);
    }
    // push appends inside the database, so two photos landing at the same
    // moment both stay rather than the second overwriting the first.
    data.photoUrls = { push: input.addPhotoUrl };
    if (!item.photoUrl) data.photoUrl = input.addPhotoUrl;
  } else if (input.removePhotoUrl) {
    // Done inside the database for the same reason push is: whatever else
    // landed on the item a moment ago stays.
    await prisma.$executeRaw`
      UPDATE "TaskChecklistItem"
      SET "photoUrls" = array_remove("photoUrls", ${input.removePhotoUrl}),
          "photoUrl" = (array_remove("photoUrls", ${input.removePhotoUrl}))[1]
      WHERE "id" = ${itemId}`;
  }

  if (input.completed !== undefined) {
    data.completed = input.completed;
    data.completedAt = input.completed ? new Date() : null;
    data.completedById = input.completed ? viewer.id : null;
  }

  const updated = await prisma.taskChecklistItem.update({ where: { id: itemId }, data });

  // First tick on a fresh job starts the clock on it.
  if (input.completed && item.task.status === "ASSIGNED") {
    await prisma.task.update({
      where: { id },
      data: { status: "IN_PROGRESS", startedAt: new Date() },
    });
  }

  const [total, done] = await Promise.all([
    prisma.taskChecklistItem.count({ where: { taskId: id } }),
    prisma.taskChecklistItem.count({ where: { taskId: id, completed: true } }),
  ]);

  return ok({ item: updated, progress: { done, total } });
});
