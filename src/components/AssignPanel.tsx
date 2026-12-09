"use client";

import { useState } from "react";
import useSWR from "swr";
import { api, fetcher } from "@/lib/client";
import { Avatar, ErrorNote } from "@/components/ui";

type Proposal = {
  chosenUserId: string | null;
  chosenUserName: string | null;
  reasoning: string;
  confidence: "high" | "medium" | "low";
  method: "ai" | "rules";
  ruleConflicts: string[];
  candidates: { userId: string; name: string; score: number; reasons: string[] }[];
  rejected: { name: string; reason: string }[];
};

export type PersonOnTask = { id: string; name: string; avatarColor?: string };

const CONFIDENCE_CLASS = {
  high: "bg-moss-100 text-moss-800 ring-moss-200",
  medium: "bg-ochre-100 text-ochre-800 ring-ochre-200",
  low: "bg-rust-100 text-rust-800 ring-rust-200",
};

/**
 * Manager-only: who is on this job. One person leads it and any number can
 * help — a duo clean is a lead plus one helper. The scheduler can be asked who
 * should lead; helpers are always added by hand.
 */
export function AssignPanel({
  taskId,
  people,
  onAssigned,
}: {
  taskId: string;
  /** Lead first, then helpers. */
  people: PersonOnTask[];
  onAssigned: () => void | Promise<unknown>;
}) {
  const { data: users } = useSWR<{ users: { id: string; name: string; role: string }[] }>(
    "/api/users",
    fetcher,
  );
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);

  const suggest = async (apply: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const response = await api<{ proposal: Proposal; applied: boolean }>(
        "/api/scheduler/propose",
        { method: "POST", json: { taskId, apply } },
      );
      if (response.applied) {
        // The answer is on the job now; leaving the suggestion up would read
        // as a question that still needs answering.
        setProposal(null);
        await onAssigned();
      } else {
        setProposal(response.proposal);
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The scheduler couldn't run");
    } finally {
      setBusy(false);
    }
  };

  /** Saves the whole line-up, lead first. */
  const save = async (ids: string[]) => {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/tasks/${taskId}`, { method: "PATCH", json: { assigneeIds: ids } });
      // Any suggestion on screen was about the line-up before this change.
      setProposal(null);
      setShowAll(false);
      await onAssigned();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not assign");
    } finally {
      setBusy(false);
    }
  };

  const ids = people.map((person) => person.id);
  const add = (userId: string) => save([...ids.filter((id) => id !== userId), userId]);
  const remove = (userId: string) => save(ids.filter((id) => id !== userId));
  const makeLead = (userId: string) => save([userId, ...ids.filter((id) => id !== userId)]);
  /** What taking the scheduler's answer does: that person leads, helpers stay. */
  const replaceLead = (userId: string) =>
    save([userId, ...ids.slice(1).filter((id) => id !== userId)]);

  const available = (users?.users ?? []).filter((user) => !ids.includes(user.id));

  return (
    <section className="card card-pad space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="section-title">Assignment</h2>
        {people.length > 1 ? (
          <span className="chip bg-brand-50 text-brand-700 ring-brand-200">
            {people.length === 2 ? "Duo" : `Team of ${people.length}`}
          </span>
        ) : null}
      </div>

      {people.length ? (
        <ul className="space-y-1.5" aria-label="People on this job">
          {people.map((person, index) => (
            <li
              key={person.id}
              className="flex items-center gap-2 rounded-lg border border-ink-200 bg-white px-2.5 py-1.5"
            >
              <Avatar name={person.name} color={person.avatarColor} size={24} />
              <span className="min-w-0 flex-1 truncate text-sm font-medium text-ink-800">
                {person.name}
              </span>
              {index === 0 ? (
                people.length > 1 ? (
                  <span className="chip bg-ink-100 text-ink-600 ring-ink-200">Lead</span>
                ) : null
              ) : (
                <button
                  type="button"
                  className="text-xs text-brand-600 hover:underline disabled:opacity-50"
                  disabled={busy}
                  onClick={() => makeLead(person.id)}
                >
                  Make lead
                </button>
              )}
              <button
                type="button"
                className="btn-ghost shrink-0 px-2 py-0.5 text-xs"
                disabled={busy}
                aria-label={`Remove ${person.name} from this job`}
                onClick={() => remove(person.id)}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="rounded-lg bg-ochre-50 px-3 py-2 text-sm text-ochre-800">
          Nobody is on this job yet.
        </p>
      )}

      <div>
        <label className="label" htmlFor={`add-person-${taskId}`}>
          {people.length ? "Add another person" : "Assign someone"}
        </label>
        {/* Always shows the prompt: picking a name adds that person and the
            list above is what says who is on the job. */}
        <select
          id={`add-person-${taskId}`}
          className="input"
          value=""
          disabled={busy || !available.length}
          onChange={(event) => {
            if (event.target.value) void add(event.target.value);
          }}
        >
          <option value="">
            {available.length ? "Choose someone…" : "Everyone is already on this job"}
          </option>
          {available.map((user) => (
            <option key={user.id} value={user.id}>
              {user.name} ({user.role.toLowerCase()})
            </option>
          ))}
        </select>
        <p className="mt-1 text-xs text-ink-500">
          For a duo clean, add both people. Everyone listed sees the job, can tick the checklist
          and add photos, and gets the calendar invite.
        </p>
      </div>

      <div className="flex flex-wrap gap-2 border-t border-ink-100 pt-3">
        <button type="button" className="btn-secondary" disabled={busy} onClick={() => suggest(false)}>
          {busy ? "Thinking…" : "Suggest a cleaner"}
        </button>
        <button
          type="button"
          className={people.length ? "btn-secondary" : "btn-primary"}
          disabled={busy}
          onClick={() => suggest(true)}
        >
          Auto-assign
        </button>
      </div>

      <ErrorNote error={error} />

      {proposal ? (
        <div className="space-y-2 rounded-lg border border-brand-200 bg-brand-50/60 p-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className={`chip ${CONFIDENCE_CLASS[proposal.confidence]}`}>
              {proposal.confidence} confidence
            </span>
            <span className="chip bg-ink-100 text-ink-600 ring-ink-200">
              {proposal.method === "ai" ? "AI decision" : "Rule scoring"}
            </span>
            <button
              type="button"
              className="ml-auto text-xs text-ink-500 hover:underline"
              onClick={() => setProposal(null)}
            >
              Dismiss
            </button>
          </div>

          {proposal.chosenUserName ? (
            <p className="font-medium text-ink-900">→ {proposal.chosenUserName}</p>
          ) : (
            <p className="font-medium text-rust-700">No suitable person available</p>
          )}
          <p className="text-sm text-ink-700">{proposal.reasoning}</p>

          {proposal.ruleConflicts.length ? (
            <ul className="list-inside list-disc text-xs text-ochre-800">
              {proposal.ruleConflicts.map((conflict) => (
                <li key={conflict}>{conflict}</li>
              ))}
            </ul>
          ) : null}

          {proposal.chosenUserId ? (
            <button
              type="button"
              className="btn-primary"
              disabled={busy}
              onClick={() => replaceLead(proposal.chosenUserId!)}
            >
              {people.length && people[0].id !== proposal.chosenUserId
                ? `Give it to ${proposal.chosenUserName} instead`
                : `Assign ${proposal.chosenUserName}`}
            </button>
          ) : null}

          <button
            type="button"
            className="text-xs text-brand-600 hover:underline"
            onClick={() => setShowAll((value) => !value)}
          >
            {showAll ? "Hide" : "Show"} all {proposal.candidates.length} candidate
            {proposal.candidates.length === 1 ? "" : "s"}
            {proposal.rejected.length ? ` and ${proposal.rejected.length} ruled out` : ""}
          </button>

          {showAll ? (
            <div className="space-y-2 border-t border-brand-200 pt-2">
              {proposal.candidates.map((candidate) => (
                <div key={candidate.userId} className="flex items-start gap-2 text-sm">
                  <Avatar name={candidate.name} size={22} />
                  <div className="min-w-0 flex-1">
                    <p className="font-medium text-ink-800">
                      {candidate.name}{" "}
                      <span className="text-xs font-normal text-ink-500">
                        score {candidate.score}
                      </span>
                    </p>
                    <p className="text-xs text-ink-500">{candidate.reasons.join(" · ")}</p>
                  </div>
                  <button
                    type="button"
                    className="btn-ghost shrink-0 px-2 py-0.5 text-xs"
                    disabled={busy}
                    onClick={() => replaceLead(candidate.userId)}
                  >
                    Pick
                  </button>
                </div>
              ))}

              {proposal.rejected.map((rejected) => (
                <p key={rejected.name} className="text-xs text-ink-400">
                  ✕ {rejected.name} — {rejected.reason}
                </p>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
