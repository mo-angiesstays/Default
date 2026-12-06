"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import useSWR from "swr";
import type { Role } from "@prisma/client";
import { fetcher } from "@/lib/client";
import { TASK_STATUS_CLASS, TASK_STATUS_LABEL, TASK_TYPE_LABEL } from "@/lib/labels";
import { EmptyState, ErrorNote, Spinner } from "@/components/ui";
import { taskPeople, taskPeopleLabel, type TaskSummary } from "@/components/TaskCard";

type View = "list" | "week" | "month";
const VIEWS: View[] = ["list", "week", "month"];
const VIEW_KEY = "turnkeep.calendar.view";
/** How far ahead the list looks from its first day. */
const LIST_DAYS = 28;

export function CalendarView({ role }: { role: Role }) {
  const [anchor, setAnchor] = useState(() => startOfWeek(new Date()));
  const [view, setView] = useState<View>("week");

  // Remembers the last view somebody picked. A phone has no room for a
  // seven-column grid, so it starts on the list until told otherwise.
  useEffect(() => {
    let stored: string | null = null;
    try {
      stored = window.localStorage.getItem(VIEW_KEY);
    } catch {
      // Private browsing: fall through to the default.
    }
    const initial = VIEWS.includes(stored as View)
      ? (stored as View)
      : window.matchMedia("(max-width: 639px)").matches
        ? "list"
        : "week";
    if (initial !== "week") {
      setView(initial);
      setAnchor(homeAnchor(initial));
    }
  }, []);

  const changeView = (next: View) => {
    setView(next);
    setAnchor(homeAnchor(next));
    try {
      window.localStorage.setItem(VIEW_KEY, next);
    } catch {
      // Not being able to remember the choice is not worth an error.
    }
  };

  const { from, to, days } = useMemo(() => {
    if (view === "list") {
      const start = startOfDay(anchor);
      return { from: start, to: addDays(start, LIST_DAYS), days: buildDays(start, LIST_DAYS) };
    }
    if (view === "week") {
      const start = startOfWeek(anchor);
      const end = addDays(start, 7);
      return { from: start, to: end, days: buildDays(start, 7) };
    }
    const monthStart = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
    const gridStart = startOfWeek(monthStart);
    const gridDays = 42;
    return { from: gridStart, to: addDays(gridStart, gridDays), days: buildDays(gridStart, gridDays) };
  }, [anchor, view]);

  const { data, error, isLoading } = useSWR<{ tasks: TaskSummary[] }>(
    `/api/tasks?from=${from.toISOString()}&to=${to.toISOString()}&limit=500`,
    fetcher,
    { refreshInterval: 60_000 },
  );

  const byDay = useMemo(() => {
    const map = new Map<string, TaskSummary[]>();
    for (const task of data?.tasks ?? []) {
      if (!task.scheduledStart) continue;
      const key = dayKey(new Date(task.scheduledStart));
      const list = map.get(key) ?? [];
      list.push(task);
      map.set(key, list);
    }
    return map;
  }, [data]);

  const shift = (direction: number) =>
    setAnchor((current) =>
      view === "list"
        ? addDays(current, direction * LIST_DAYS)
        : view === "week"
          ? addDays(current, direction * 7)
          : new Date(current.getFullYear(), current.getMonth() + direction, 1),
    );

  const rangeLabel =
    view === "list"
      ? `${from.toLocaleDateString(undefined, { month: "short", day: "numeric" })} – ${addDays(
          to,
          -1,
        ).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}`
      : (view === "month" ? anchor : from).toLocaleDateString(undefined, {
          month: "long",
          year: "numeric",
        });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold text-ink-900">Calendar</h1>
        <div className="flex items-center gap-2">
          <div className="flex gap-1 rounded-lg bg-ink-100 p-1">
            {VIEWS.map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={view === value}
                onClick={() => changeView(value)}
                className={`rounded-md px-3 py-1 text-sm capitalize ${
                  view === value ? "bg-white font-medium shadow-sm" : "text-ink-600"
                }`}
              >
                {value}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="btn-secondary px-2"
            aria-label="Earlier"
            onClick={() => shift(-1)}
          >
            ←
          </button>
          <button
            type="button"
            className="btn-secondary"
            onClick={() => setAnchor(homeAnchor(view))}
          >
            Today
          </button>
          <button
            type="button"
            className="btn-secondary px-2"
            aria-label="Later"
            onClick={() => shift(1)}
          >
            →
          </button>
        </div>
      </div>

      <p className="text-sm text-ink-500">{rangeLabel}</p>

      <ErrorNote error={error} />
      {isLoading ? <Spinner /> : null}

      {view === "list" ? (
        <ScheduleList days={days} byDay={byDay} showPeople={role === "MANAGER"} />
      ) : (
      <div className="grid grid-cols-7 gap-px overflow-hidden rounded-xl border border-ink-200 bg-ink-200">
        {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((label) => (
          <div key={label} className="bg-ink-50 px-2 py-1.5 text-center text-xs font-semibold text-ink-500">
            {label}
          </div>
        ))}

        {days.map((day) => {
          const tasks = byDay.get(dayKey(day)) ?? [];
          const isToday = dayKey(day) === dayKey(new Date());
          const outOfMonth = view === "month" && day.getMonth() !== anchor.getMonth();

          return (
            <div
              key={day.toISOString()}
              className={`min-h-28 bg-white p-1.5 ${outOfMonth ? "opacity-40" : ""}`}
            >
              <p
                className={`mb-1 text-xs font-medium ${
                  isToday
                    ? "inline-flex h-5 w-5 items-center justify-center rounded-full bg-brand-600 text-white"
                    : "text-ink-500"
                }`}
              >
                {day.getDate()}
              </p>
              <div className="space-y-1">
                {tasks.slice(0, 4).map((task) => (
                  <Link
                    key={task.id}
                    href={`/tasks/${task.id}`}
                    title={`${task.title} — ${taskPeopleLabel(task) ?? "unassigned"}`}
                    className={`block truncate rounded px-1.5 py-0.5 text-[11px] ring-1 ring-inset ${
                      TASK_STATUS_CLASS[task.status]
                    }`}
                  >
                    {new Date(task.scheduledStart!).toLocaleTimeString(undefined, {
                      hour: "numeric",
                    })}{" "}
                    {task.property?.name ?? TASK_TYPE_LABEL[task.type]}
                  </Link>
                ))}
                {tasks.length > 4 ? (
                  <p className="px-1 text-[11px] text-ink-400">+{tasks.length - 4} more</p>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
      )}

      {!isLoading && !data?.tasks.length ? (
        <EmptyState
          title="Nothing scheduled in this range"
          body={
            role === "MANAGER"
              ? "Turnovers appear here as Hostaway check-outs sync in."
              : "You have no jobs scheduled in this range."
          }
        />
      ) : null}
    </div>
  );
}

/**
 * The schedule as a list, one block per day, in the manner of the Schedule
 * view in Google Calendar: days with nothing on them are left out, so a quiet
 * fortnight is a short page rather than fourteen empty boxes.
 */
function ScheduleList({
  days,
  byDay,
  showPeople,
}: {
  days: Date[];
  byDay: Map<string, TaskSummary[]>;
  showPeople: boolean;
}) {
  const busyDays = days.filter((day) => byDay.get(dayKey(day))?.length);
  if (!busyDays.length) return null;
  const today = dayKey(new Date());

  return (
    <div className="overflow-hidden rounded-xl border border-ink-200 bg-white">
      {busyDays.map((day) => {
        const tasks = byDay.get(dayKey(day)) ?? [];
        const isToday = dayKey(day) === today;
        return (
          <section
            key={day.toISOString()}
            aria-label={day.toLocaleDateString(undefined, {
              weekday: "long",
              month: "long",
              day: "numeric",
            })}
            className="flex gap-3 border-b border-ink-100 px-3 py-2.5 last:border-b-0 sm:gap-4 sm:px-4"
          >
            <div className="flex w-16 shrink-0 items-baseline gap-1.5 pt-1.5 sm:w-24">
              <span
                className={`text-lg font-semibold tabular-nums ${
                  isToday
                    ? "inline-flex h-8 w-8 items-center justify-center rounded-full bg-brand-600 text-white"
                    : "text-ink-900"
                }`}
              >
                {day.getDate()}
              </span>
              <span className="text-[11px] font-semibold uppercase tracking-wide text-ink-500">
                {day.toLocaleDateString(undefined, { month: "short" })},{" "}
                {day.toLocaleDateString(undefined, { weekday: "short" })}
              </span>
            </div>

            <ul className="min-w-0 flex-1 divide-y divide-ink-100">
              {tasks.map((task) => {
                const people = taskPeople(task);
                return (
                  <li key={task.id}>
                    <Link
                      href={`/tasks/${task.id}`}
                      className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg px-2 py-2 hover:bg-ink-50"
                    >
                      <span className="w-16 shrink-0 text-sm tabular-nums text-ink-600">
                        {new Date(task.scheduledStart!).toLocaleTimeString(undefined, {
                          hour: "numeric",
                          minute: "2-digit",
                        })}
                      </span>
                      <span
                        aria-hidden
                        className="h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{ backgroundColor: task.property?.color ?? "#7f7564" }}
                      />
                      <span className="min-w-0 flex-1 basis-40 truncate text-sm font-medium text-ink-900">
                        {task.property?.name ?? task.title}
                        <span className="font-normal text-ink-500">
                          {" "}
                          · {TASK_TYPE_LABEL[task.type]}
                        </span>
                      </span>
                      {showPeople ? (
                        people.length ? (
                          <span className="shrink-0 text-xs text-ink-600">
                            {people.length > 1 ? (
                              <span className="chip mr-1.5 bg-brand-50 text-brand-700 ring-brand-200">
                                {people.length === 2 ? "Duo" : `Team of ${people.length}`}
                              </span>
                            ) : null}
                            {taskPeopleLabel(task)}
                          </span>
                        ) : (
                          <span className="chip shrink-0 bg-ochre-100 text-ochre-800 ring-ochre-200">
                            Unassigned
                          </span>
                        )
                      ) : people.length > 1 ? (
                        <span className="shrink-0 text-xs text-ink-600">
                          {taskPeopleLabel(task)}
                        </span>
                      ) : null}
                      {/* "Unassigned" is already said by the people column. */}
                      {showPeople && task.status === "UNASSIGNED" ? null : (
                        <span className={`chip shrink-0 ${TASK_STATUS_CLASS[task.status]}`}>
                          {TASK_STATUS_LABEL[task.status]}
                        </span>
                      )}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

/** Where "Today" lands in each view. */
function homeAnchor(view: View): Date {
  return view === "list" ? startOfDay(new Date()) : startOfWeek(new Date());
}

function startOfDay(date: Date): Date {
  const copy = new Date(date);
  copy.setHours(0, 0, 0, 0);
  return copy;
}

function startOfWeek(date: Date): Date {
  const copy = new Date(date);
  copy.setHours(0, 0, 0, 0);
  copy.setDate(copy.getDate() - copy.getDay());
  return copy;
}

function addDays(date: Date, days: number): Date {
  const copy = new Date(date);
  copy.setDate(copy.getDate() + days);
  return copy;
}

function buildDays(start: Date, count: number): Date[] {
  return Array.from({ length: count }, (_, index) => addDays(start, index));
}

function dayKey(date: Date): string {
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}
