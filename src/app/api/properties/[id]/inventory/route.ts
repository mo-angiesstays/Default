import { z } from "zod";
import { handler, ok, parseBody, requireManager, requireUser } from "@/lib/api";
import { prisma } from "@/lib/db";
import {
  CHECK_SUMMARY_SELECT,
  inventoryPeriod,
  periodLabel,
  requireInventoryAccess,
} from "@/lib/inventory";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

/**
 * The property's inventory list, whether this month's check has been done, and
 * the last few checks. Cleaners with a job at the property get the same answer
 * as managers; they need the list to do the check.
 */
export const GET = handler(async (_request: Request, context: Context) => {
  const user = await requireUser();
  const { id } = await context.params;
  const property = await requireInventoryAccess(user, id);
  const period = inventoryPeriod(property.timezone);

  const [items, checks] = await Promise.all([
    prisma.inventoryItem.findMany({
      where: { propertyId: id },
      orderBy: [{ room: "asc" }, { position: "asc" }, { createdAt: "asc" }],
      select: { id: true, room: true, name: true, quantity: true, notes: true },
    }),
    prisma.inventoryCheck.findMany({
      where: { propertyId: id },
      orderBy: { createdAt: "desc" },
      take: 6,
      select: CHECK_SUMMARY_SELECT,
    }),
  ]);

  const thisMonth = checks.find((check) => check.period === period) ?? null;

  return ok({
    property: { id: property.id, name: property.name },
    period,
    periodLabel: periodLabel(period),
    items,
    due: items.length > 0 && !thisMonth,
    thisMonth,
    lastCheck: checks[0] ?? null,
    checks,
  });
});

const itemSchema = z.object({
  room: z.string().trim().min(1).max(60).default("General"),
  name: z.string().trim().min(1, "Give the item a name").max(120),
  quantity: z.number().int().min(1).max(999).default(1),
  notes: z.string().trim().max(300).nullish(),
});

const addSchema = z.object({
  items: z.array(itemSchema).min(1, "Add at least one item").max(500),
});

/** Adds one item or a pasted list of them. */
export const POST = handler(async (request: Request, context: Context) => {
  const user = await requireManager();
  const { id } = await context.params;
  await requireInventoryAccess(user, id);
  const { items } = await parseBody(request, addSchema);

  // New items go after what is already in their room.
  const last = await prisma.inventoryItem.groupBy({
    by: ["room"],
    where: { propertyId: id },
    _max: { position: true },
  });
  const next = new Map(last.map((row) => [row.room, (row._max.position ?? 0) + 1]));

  await prisma.inventoryItem.createMany({
    data: items.map((item) => {
      const position = next.get(item.room) ?? 0;
      next.set(item.room, position + 1);
      return {
        propertyId: id,
        room: item.room,
        name: item.name,
        quantity: item.quantity,
        notes: item.notes || null,
        position,
      };
    }),
  });

  return ok({ added: items.length }, 201);
});
