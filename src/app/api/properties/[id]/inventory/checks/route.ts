import { z } from "zod";
import { badRequest, conflict, forbidden, handler, ok, parseBody, requireUser } from "@/lib/api";
import { prisma } from "@/lib/db";
import {
  CHECK_SUMMARY_SELECT,
  inventoryPeriod,
  periodLabel,
  requireInventoryAccess,
} from "@/lib/inventory";
import { notifyManagers } from "@/lib/notifications";
import { isOnTask } from "@/lib/task-people";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

const checkSchema = z.object({
  taskId: z.string().min(1).optional(),
  notes: z.string().trim().max(1000).nullish(),
  lines: z
    .array(
      z.object({
        itemId: z.string().min(1),
        status: z.enum(["PRESENT", "MISSING"]),
        note: z.string().trim().max(300).nullish(),
      }),
    )
    .min(1),
});

/**
 * Records one walk through the inventory. Every item on the list has to be
 * answered: a check that skipped half the house would read as "all there".
 */
export const POST = handler(async (request: Request, context: Context) => {
  const user = await requireUser();
  const { id } = await context.params;
  const property = await requireInventoryAccess(user, id);
  const input = await parseBody(request, checkSchema);
  const isManager = user.role === "MANAGER";

  let taskId: string | null = null;
  if (input.taskId) {
    const task = await prisma.task.findFirst({
      where: { id: input.taskId, propertyId: id },
      select: { id: true, assigneeId: true },
    });
    if (!task) throw badRequest("That job isn't at this property");
    if (!isManager && !(await isOnTask(task, user.id))) throw forbidden();
    taskId = task.id;
  } else if (!isManager) {
    throw badRequest("Open the check from one of your jobs at this property");
  }

  const period = inventoryPeriod(property.timezone);

  // One check a month from the cleaning side. A second cleaner on the same
  // job, or the next visit, shouldn't be asked to count the house again.
  if (!isManager) {
    const done = await prisma.inventoryCheck.findFirst({
      where: { propertyId: id, period },
      select: { checkedBy: { select: { name: true } } },
    });
    if (done) {
      throw conflict(
        `${done.checkedBy?.name ?? "Somebody"} has already done this month's inventory check`,
      );
    }
  }

  const items = await prisma.inventoryItem.findMany({
    where: { propertyId: id },
    select: { id: true, room: true, name: true, quantity: true },
  });
  if (!items.length) throw badRequest("This property has no inventory list yet");

  const answers = new Map(input.lines.map((line) => [line.itemId, line]));
  const unanswered = items.filter((item) => !answers.has(item.id));
  if (unanswered.length) {
    throw badRequest(
      unanswered.length === 1
        ? `"${unanswered[0].name}" still needs an answer`
        : `${unanswered.length} items still need an answer`,
    );
  }

  const lines = items.map((item) => {
    const answer = answers.get(item.id)!;
    return {
      itemId: item.id,
      room: item.room,
      name: item.name,
      quantity: item.quantity,
      status: answer.status,
      note: answer.note || null,
    };
  });
  const missing = lines.filter((line) => line.status === "MISSING");

  const check = await prisma.inventoryCheck.create({
    data: {
      propertyId: id,
      taskId,
      checkedById: user.id,
      period,
      notes: input.notes || null,
      itemCount: lines.length,
      missingCount: missing.length,
      lines: { create: lines },
    },
    select: CHECK_SUMMARY_SELECT,
  });

  if (missing.length) {
    const names = missing.slice(0, 4).map((line) => line.name);
    const more = missing.length - names.length;
    await notifyManagers({
      kind: "inventory",
      title:
        missing.length === 1
          ? `1 item missing at ${property.name}`
          : `${missing.length} items missing at ${property.name}`,
      body: `${user.name}'s ${periodLabel(period)} inventory check: ${names.join(", ")}${
        more > 0 ? ` and ${more} more` : ""
      }.`,
      link: `/properties/${id}#inventory`,
    });
  }

  return ok({ check }, 201);
});
