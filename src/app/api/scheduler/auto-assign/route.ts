import { z } from "zod";
import { handler, ok, parseBody, requireManager } from "@/lib/api";
import { isAutoAssignEnabled, setAutoAssignEnabled } from "@/lib/settings";

export const dynamic = "force-dynamic";

const schema = z.object({ enabled: z.boolean() });

export const GET = handler(async () => {
  await requireManager();
  return ok({ autoAssign: await isAutoAssignEnabled() });
});

/** Turns the scheduled auto-assign step on or off. */
export const POST = handler(async (request: Request) => {
  await requireManager();
  const input = await parseBody(request, schema);
  await setAutoAssignEnabled(input.enabled);
  return ok({ autoAssign: input.enabled });
});
