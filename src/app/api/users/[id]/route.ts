import {
  badRequest,
  conflict,
  forbidden,
  handler,
  notFound,
  ok,
  parsePatch,
  requireUser,
} from "@/lib/api";
import { hashPassword, verifyPassword } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { updateUserSchema } from "@/lib/validation";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

export const GET = handler(async (_request: Request, context: Context) => {
  const viewer = await requireUser();
  const { id } = await context.params;

  const user = await prisma.user.findUnique({
    where: { id },
    include: {
      availability: { orderBy: [{ dayOfWeek: "asc" }, { startMin: "asc" }] },
      timeOff: { where: { endsAt: { gte: new Date() } }, orderBy: { startsAt: "asc" } },
      propertyAssignments: { include: { property: { select: { id: true, name: true } } } },
    },
  });
  if (!user) throw notFound("That person isn't in the team list");

  const { passwordHash, hourlyRate, ...rest } = user;
  return ok({
    user: {
      ...rest,
      // Only managers and the person themselves see the pay rate.
      hourlyRate:
        viewer.role === "MANAGER" || viewer.id === id ? (hourlyRate?.toString() ?? null) : undefined,
    },
  });
});

export const PATCH = handler(async (request: Request, context: Context) => {
  const viewer = await requireUser();
  const { id } = await context.params;
  const input = await parsePatch(request, updateUserSchema);

  const isSelf = viewer.id === id;
  if (!isSelf && viewer.role !== "MANAGER") {
    throw forbidden("Only a manager can edit someone else's profile");
  }
  // Staff may edit their own details but never promote themselves.
  if (!isSelf || viewer.role !== "MANAGER") {
    if (input.role !== undefined || input.active !== undefined || input.hourlyRate !== undefined) {
      if (viewer.role !== "MANAGER") throw forbidden("Only a manager can change role, status or pay");
    }
  }

  const target = await prisma.user.findUnique({
    where: { id },
    select: { email: true, passwordHash: true },
  });
  if (!target) throw notFound("That person isn't in the team list");

  const email = input.email?.toLowerCase().trim();
  const emailChanging = email !== undefined && email !== target.email;
  // Staff could never change their own email: it was quietly ignored. They can
  // now, like their password, once they have shown they know the current one.
  // A manager can already reset anybody's, so is not asked.
  if (isSelf && (emailChanging || input.password)) {
    if (input.currentPassword) {
      if (!(await verifyPassword(input.currentPassword, target.passwordHash))) {
        throw badRequest("The current password isn't right");
      }
    } else if (viewer.role !== "MANAGER") {
      throw badRequest("Enter your current password to change your email or password");
    }
  }
  if (emailChanging) {
    const taken = await prisma.user.findUnique({ where: { email }, select: { id: true } });
    if (taken) throw conflict("Somebody else already signs in with that email");
  }

  const data: Record<string, unknown> = {};
  for (const key of [
    "name",
    "phone",
    "timezone",
    "skills",
    "maxDailyTasks",
    "avatarColor",
    "notes",
  ] as const) {
    if (input[key] !== undefined) data[key] = input[key];
  }
  if (viewer.role === "MANAGER") {
    if (input.role !== undefined) data.role = input.role;
    if (input.active !== undefined) data.active = input.active;
    if (input.hourlyRate !== undefined) data.hourlyRate = input.hourlyRate;
  }
  if (emailChanging) data.email = email;
  if (input.password) data.passwordHash = await hashPassword(input.password);

  const updated = await prisma.user.update({
    where: { id },
    data,
    select: { id: true, name: true, email: true, role: true, active: true },
  });

  return ok({ user: updated });
});

export const DELETE = handler(async (_request: Request, context: Context) => {
  const viewer = await requireUser();
  if (viewer.role !== "MANAGER") throw forbidden("Only a manager can deactivate people");
  const { id } = await context.params;
  if (viewer.id === id) throw forbidden("You can't deactivate your own account");

  // Deactivate rather than delete so task and time history stays intact.
  await prisma.user.update({ where: { id }, data: { active: false } });
  return ok({ ok: true });
});
