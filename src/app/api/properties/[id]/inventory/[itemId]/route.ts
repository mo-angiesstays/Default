import { z } from "zod";
import { handler, notFound, ok, parsePatch, requireManager } from "@/lib/api";
import { prisma } from "@/lib/db";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string; itemId: string }> };

const patchSchema = z.object({
  room: z.string().trim().min(1).max(60).optional(),
  name: z.string().trim().min(1, "Give the item a name").max(120).optional(),
  quantity: z.number().int().min(1).max(999).optional(),
  notes: z.string().trim().max(300).nullish(),
});

async function findItem(propertyId: string, itemId: string) {
  const item = await prisma.inventoryItem.findFirst({
    where: { id: itemId, propertyId },
    select: { id: true },
  });
  if (!item) throw notFound("That item is no longer on the list");
  return item;
}

export const PATCH = handler(async (request: Request, context: Context) => {
  await requireManager();
  const { id, itemId } = await context.params;
  await findItem(id, itemId);
  const input = await parsePatch(request, patchSchema);

  const item = await prisma.inventoryItem.update({
    where: { id: itemId },
    data: { ...input, notes: input.notes === undefined ? undefined : input.notes || null },
    select: { id: true, room: true, name: true, quantity: true, notes: true },
  });
  return ok({ item });
});

/** Past checks keep their own copy of the item, so removing it loses no history. */
export const DELETE = handler(async (_request: Request, context: Context) => {
  await requireManager();
  const { id, itemId } = await context.params;
  await findItem(id, itemId);
  await prisma.inventoryItem.delete({ where: { id: itemId } });
  return ok({ ok: true });
});
