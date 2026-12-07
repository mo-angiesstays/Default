import type { TaskStatus } from "@prisma/client";
import {
  badRequest,
  forbidden,
  handler,
  notFound,
  ok,
  parseBody,
  requireUser,
} from "@/lib/api";
import { prisma } from "@/lib/db";
import { notifyManagers, notifyUsers } from "@/lib/notifications";
import { addTaskChannelMembers } from "@/lib/chat";
import { HELPERS_INCLUDE, isOnTask, peopleOnTask } from "@/lib/task-people";
import { outstandingRequiredItems } from "@/lib/tasks";
import { minutesBetween } from "@/lib/time";
import { updateTaskSchema } from "@/lib/validation";

export const dynamic = "force-dynamic";

/**
 * Clocks someone out when they finish the job they were clocked into.
 *
 * Marking a task complete and stopping the clock were two separate actions,
 * and the first one looks like finishing — so the clock kept running after the
 * cleaner had gone home, and the hours it recorded were whatever happened
 * before somebody noticed. The clock stops at the moment the work was marked
 * complete, not when the mistake is spotted.
 *
 * Everybody clocked into this job is clocked out, because on a duo clean the
 * job is finished for both people the moment one of them marks it complete.
 * Only entries for this task are touched: a clock-in against some other job is
 * still running for a reason.
 */
async function closeOpenTimeEntries(taskId: string, clockOutAt: Date) {
  const open = await prisma.timeEntry.findMany({
    where: { taskId, clockOutAt: null },
  });

  for (const entry of open) {
    await prisma.timeEntry.update({
      where: { id: entry.id },
      data: {
        clockOutAt,
        minutes: Math.max(0, minutesBetween(entry.clockInAt, clockOutAt)),
      },
    });
  }
}

type Context = { params: Promise<{ id: string }> };

export const GET = handler(async (_request: Request, context: Context) => {
  const viewer = await requireUser();
  const { id } = await context.params;

  const task = await prisma.task.findUnique({
    where: { id },
    include: {
      property: true,
      assignee: { select: { id: true, name: true, email: true, phone: true, avatarColor: true } },
      helpers: HELPERS_INCLUDE,
      createdBy: { select: { id: true, name: true } },
      reservation: true,
      checklistItems: {
        orderBy: [{ position: "asc" }],
        include: { completedBy: { select: { id: true, name: true } } },
      },
      carriedIssues: {
        include: {
          issue: {
            include: {
              reportedBy: { select: { id: true, name: true } },
              resolvedBy: { select: { id: true, name: true } },
            },
          },
        },
      },
      comments: {
        orderBy: { createdAt: "asc" },
        include: { user: { select: { id: true, name: true, avatarColor: true } } },
      },
      timeEntries: {
        orderBy: { clockInAt: "desc" },
        include: { user: { select: { id: true, name: true } } },
      },
    },
  });
  if (!task) throw notFound("That task no longer exists");

  const onIt =
    task.assigneeId === viewer.id || task.helpers.some((h) => h.user.id === viewer.id);
  if (viewer.role !== "MANAGER" && !onIt) {
    throw forbidden("That task isn't assigned to you");
  }

  // An issue belongs on the visit it was reported on for good, closed or
  // not. Older closed issues lost that link when they were closed, so they are
  // put back here from the issue's own record of where it started.
  const linked = new Set(task.carriedIssues.map((carry) => carry.issueId));
  const reportedHere = await prisma.issue.findMany({
    where: { originTaskId: id, id: { notIn: [...linked] } },
    include: {
      reportedBy: { select: { id: true, name: true } },
      resolvedBy: { select: { id: true, name: true } },
    },
    orderBy: { createdAt: "asc" },
  });
  const carriedIssues = [
    ...task.carriedIssues,
    ...reportedHere.map((issue) => ({
      id: `origin-${issue.id}`,
      issueId: issue.id,
      taskId: id,
      acknowledged: true,
      createdAt: issue.createdAt,
      issue,
    })),
  ];

  return ok({ task: { ...task, carriedIssues } });
});

/** Which status moves make sense from where. */
const ALLOWED_TRANSITIONS: Record<TaskStatus, TaskStatus[]> = {
  UNASSIGNED: ["ASSIGNED", "CANCELLED"],
  ASSIGNED: ["ACCEPTED", "IN_PROGRESS", "UNASSIGNED", "BLOCKED", "CANCELLED"],
  ACCEPTED: ["IN_PROGRESS", "BLOCKED", "UNASSIGNED", "CANCELLED"],
  IN_PROGRESS: ["COMPLETED", "BLOCKED", "CANCELLED"],
  BLOCKED: ["IN_PROGRESS", "ASSIGNED", "CANCELLED"],
  COMPLETED: ["VERIFIED", "IN_PROGRESS"],
  VERIFIED: ["IN_PROGRESS"],
  CANCELLED: ["UNASSIGNED", "ASSIGNED"],
};

export const PATCH = handler(async (request: Request, context: Context) => {
  const viewer = await requireUser();
  const { id } = await context.params;
  const input = await parseBody(request, updateTaskSchema);

  const task = await prisma.task.findUnique({
    where: { id },
    include: { property: { select: { name: true } } },
  });
  if (!task) throw notFound("That task no longer exists");

  const isManager = viewer.role === "MANAGER";
  if (!isManager && !(await isOnTask(task, viewer.id))) {
    throw forbidden("That task isn't assigned to you");
  }

  const data: Record<string, unknown> = {};
  // Set when a manager changes who is on the job: lead first, then helpers.
  let people: string[] | null = null;
  const peopleBefore = await peopleOnTask(task);

  // Scheduling, reassignment and priority stay with managers.
  if (isManager) {
    for (const key of [
      "title",
      "description",
      "priority",
      "scheduledStart",
      "scheduledEnd",
      "dueAt",
      "estimatedMinutes",
    ] as const) {
      if (input[key] !== undefined) data[key] = input[key];
    }

    if (input.assigneeIds !== undefined) {
      people = [...new Set(input.assigneeIds)];
    } else if (input.assigneeId !== undefined) {
      // Choosing one person changes the lead and keeps the helpers; choosing
      // nobody clears the job completely.
      const lead = input.assigneeId || null;
      people = lead ? [lead, ...peopleBefore.slice(1).filter((id) => id !== lead)] : [];
    }

    if (people) {
      if (people.length) {
        const known = await prisma.user.findMany({
          where: { id: { in: people }, active: true },
          select: { id: true },
        });
        if (known.length !== people.length) {
          throw badRequest("One of those people is no longer an active member of the team");
        }
      }

      const lead = people[0] ?? null;
      if (lead !== task.assigneeId) {
        data.assigneeId = lead;
        data.autoAssigned = false;
        data.assignmentReason = lead ? `Assigned by ${viewer.name}` : null;
      }
      if (lead && task.status === "UNASSIGNED") data.status = "ASSIGNED";
      if (!lead && !["COMPLETED", "VERIFIED", "CANCELLED"].includes(task.status)) {
        data.status = "UNASSIGNED";
      }
    }
  }

  if (input.completionNotes !== undefined) data.completionNotes = input.completionNotes;

  if (input.status && input.status !== task.status) {
    const allowed = ALLOWED_TRANSITIONS[task.status] ?? [];
    if (!allowed.includes(input.status) && !isManager) {
      throw badRequest(`A ${task.status} task can't move straight to ${input.status}`);
    }

    // Finishing a job means the required checklist is actually done.
    if (input.status === "COMPLETED") {
      const outstanding = await outstandingRequiredItems(id);
      if (outstanding.length) {
        const missingPhotos = outstanding.filter((i) => i.reason === "photo");
        const unticked = outstanding.filter((i) => i.reason === "unticked");

        const parts: string[] = [];
        if (unticked.length) {
          parts.push(
            `${unticked.length} checklist item${unticked.length === 1 ? "" : "s"} still open (${summarise(unticked)})`,
          );
        }
        if (missingPhotos.length) {
          parts.push(
            `${missingPhotos.length} item${missingPhotos.length === 1 ? "" : "s"} still need${missingPhotos.length === 1 ? "s" : ""} a photo (${summarise(missingPhotos)})`,
          );
        }
        throw badRequest(parts.join(", and "));
      }
      data.completedAt = new Date();
      await closeOpenTimeEntries(id, data.completedAt as Date);
    }

    if (input.status === "IN_PROGRESS" && !task.startedAt) data.startedAt = new Date();
    if (input.status === "VERIFIED") {
      if (!isManager) throw forbidden("Only a manager can verify a task");
      data.verifiedAt = new Date();
    }
    data.status = input.status;
  }

  // Anything that changes the event needs a calendar re-push.
  const calendarFields = ["scheduledStart", "scheduledEnd", "assigneeId", "title", "status"];
  const peopleChanged =
    people !== null &&
    (people.length !== peopleBefore.length ||
      people.some((userId, index) => userId !== peopleBefore[index]));
  if (calendarFields.some((field) => field in data) || peopleChanged) {
    data.googleSyncedAt = null;
  }

  const helperIds = people ? people.slice(1) : null;
  const updated = await prisma.$transaction(async (tx) => {
    if (helperIds) {
      await tx.taskHelper.deleteMany({ where: { taskId: id, userId: { notIn: helperIds } } });
      await tx.taskHelper.createMany({
        // createdAt keeps the order the manager put people in.
        data: helperIds.map((userId, index) => ({
          taskId: id,
          userId,
          createdAt: new Date(Date.now() + index),
        })),
        skipDuplicates: true,
      });
    }
    return tx.task.update({
      where: { id },
      data,
      include: {
        property: { select: { name: true } },
        assignee: { select: { id: true, name: true } },
        helpers: HELPERS_INCLUDE,
      },
    });
  });

  const added = (people ?? []).filter((userId) => !peopleBefore.includes(userId));
  if (added.length) {
    await notifyUsers(
      added.filter((userId) => userId !== viewer.id),
      {
        title: "A job was assigned to you",
        body: `${updated.title} at ${updated.property.name}`,
        link: `/tasks/${id}`,
        kind: "task",
      },
    );
    await addTaskChannelMembers(id, added);
  }

  if (data.status === "COMPLETED") {
    await notifyManagers({
      title: "Job completed",
      body: `${viewer.name} finished ${updated.title}`,
      link: `/tasks/${id}`,
      kind: "task",
    });
  }

  if (data.status === "BLOCKED") {
    await notifyManagers({
      title: "Job blocked",
      body: `${updated.title} at ${updated.property.name} needs attention`,
      link: `/tasks/${id}`,
      kind: "alert",
    });
  }

  return ok({ task: updated });
});

export const DELETE = handler(async (_request: Request, context: Context) => {
  const viewer = await requireUser();
  if (viewer.role !== "MANAGER") throw forbidden("Only a manager can cancel a task");
  const { id } = await context.params;

  const task = await prisma.task.update({
    where: { id },
    data: { status: "CANCELLED", googleSyncedAt: null },
  });
  return ok({ task });
});

function summarise(items: { title: string }[]): string {
  const shown = items.slice(0, 3).map((i) => i.title).join(", ");
  return items.length > 3 ? `${shown}…` : shown;
}
