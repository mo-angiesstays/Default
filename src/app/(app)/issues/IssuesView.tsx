"use client";

import Link from "next/link";
import { useState } from "react";
import useSWR from "swr";
import type { Role } from "@prisma/client";
import { api, fetcher } from "@/lib/client";
import {
  ISSUE_STATUS_CLASS,
  ISSUE_STATUS_LABEL,
  SEVERITY_CLASS,
  SEVERITY_LABEL,
} from "@/lib/labels";
import { Avatar, Chip, EmptyState, ErrorNote, LocalTime, Modal, Spinner } from "@/components/ui";
import { ReportIssueDialog } from "@/components/ReportIssueDialog";
import { PhotoCapture, PhotoStrip } from "@/components/PhotoCapture";
import { IssueTriage } from "@/components/IssueTriage";

type Issue = {
  id: string;
  title: string;
  description: string | null;
  category: string;
  severity: keyof typeof SEVERITY_LABEL;
  status: keyof typeof ISSUE_STATUS_LABEL;
  carryCount: number;
  createdAt: string;
  resolvedAt: string | null;
  resolutionNotes: string | null;
  photoUrls: string[];
  property: { id: string; name: string; color: string };
  reportedBy: { id: string; name: string; avatarColor: string } | null;
  resolvedBy: { name: string } | null;
  originTask: { id: string; title: string; scheduledStart: string } | null;
  maintenanceTask: { id: string; status: string } | null;
  _count: { carries: number; comments: number };
};

export function IssuesView({ viewer }: { viewer: { id: string; role: Role } }) {
  const [tab, setTab] = useState<"open" | "closed">("open");
  const [reportOpen, setReportOpen] = useState(false);
  const [detail, setDetail] = useState<Issue | null>(null);

  // Both lists are kept loaded so each tab can show its count.
  const openList = useSWR<{ issues: Issue[] }>("/api/issues", fetcher, {
    refreshInterval: 60_000,
  });
  const closedList = useSWR<{ issues: Issue[] }>("/api/issues?status=RESOLVED", fetcher, {
    refreshInterval: 60_000,
  });
  const { error, isLoading } = tab === "open" ? openList : closedList;
  const mutate = () => Promise.all([openList.mutate(), closedList.mutate()]);

  const { data: properties } = useSWR<{ properties: { id: string; name: string }[] }>(
    "/api/properties",
    fetcher,
  );

  const open = openList.data?.issues ?? [];
  // The most recently closed comes first.
  const closed = [...(closedList.data?.issues ?? [])].sort((a, b) =>
    (b.resolvedAt ?? "").localeCompare(a.resolvedAt ?? ""),
  );
  const issues = tab === "open" ? open : closed;
  const sticky = open.filter((issue) => issue.carryCount >= 2);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold text-ink-900">Issues</h1>
          <p className="text-sm text-ink-500">
            An issue rides along on every turnover at its property until it&apos;s marked done.
          </p>
        </div>
        <button type="button" className="btn-primary" onClick={() => setReportOpen(true)}>
          Report an issue
        </button>
      </div>

      <div className="flex items-center gap-2" role="tablist" aria-label="Which issues to show">
        {(
          [
            ["open", "Open", openList.data ? open.length : null],
            ["closed", "Closed", closedList.data ? closed.length : null],
          ] as const
        ).map(([key, label, count]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            onClick={() => setTab(key)}
            className={`rounded-lg px-3 py-1.5 text-sm ${
              tab === key ? "bg-ink-900 text-white" : "bg-ink-100 text-ink-600"
            }`}
          >
            {label}
            {count === null ? "" : ` (${count})`}
          </button>
        ))}
      </div>

      {tab === "open" && sticky.length ? (
        <div className="rounded-xl border border-ochre-300 bg-ochre-50 px-4 py-3 text-sm text-ochre-900">
          <strong>{sticky.length}</strong> issue{sticky.length === 1 ? " has" : "s have"} been
          carried onto two or more visits without being fixed.
        </div>
      ) : null}

      <ErrorNote error={error} />
      {isLoading ? <Spinner /> : null}

      {!isLoading && !issues.length ? (
        tab === "open" ? (
          <EmptyState
            title="No open issues"
            body="Nothing waiting. Cleaners can raise issues from any task."
          />
        ) : (
          <EmptyState
            title="No closed issues yet"
            body="An issue moves here once somebody marks it completed."
          />
        )
      ) : null}

      <div className="grid gap-2 lg:grid-cols-2">
        {issues.map((issue) => (
          <button
            key={issue.id}
            type="button"
            onClick={() => setDetail(issue)}
            className="card card-pad text-left transition-shadow hover:shadow-md"
          >
            <div className="flex items-start gap-3">
              <span
                aria-hidden
                className="mt-1 h-10 w-1 shrink-0 rounded-full"
                style={{ backgroundColor: issue.property.color }}
              />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Chip className={SEVERITY_CLASS[issue.severity]}>
                    {SEVERITY_LABEL[issue.severity]}
                  </Chip>
                  <Chip className={ISSUE_STATUS_CLASS[issue.status]}>
                    {ISSUE_STATUS_LABEL[issue.status]}
                  </Chip>
                  {issue.carryCount > 1 ? (
                    <Chip className="bg-ink-100 text-ink-600 ring-ink-200">
                      Carried {issue.carryCount}×
                    </Chip>
                  ) : null}
                  {issue.maintenanceTask && issue.status !== "RESOLVED" ? (
                    <Chip className="bg-clay-50 text-clay-700 ring-clay-200">
                      Maintenance job open
                    </Chip>
                  ) : null}
                </div>
                <p className="mt-1.5 font-medium text-ink-900">{issue.title}</p>
                <p className="truncate text-sm text-ink-500">{issue.property.name}</p>
                {issue.photoUrls.length ? (
                  <div className="mt-1.5 flex gap-1">
                    {issue.photoUrls.slice(0, 4).map((url) => (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        key={url}
                        src={url}
                        alt=""
                        className="h-10 w-10 rounded border border-ink-200 object-cover"
                      />
                    ))}
                    {issue.photoUrls.length > 4 ? (
                      <span className="flex h-10 w-10 items-center justify-center rounded border border-ink-200 text-xs text-ink-500">
                        +{issue.photoUrls.length - 4}
                      </span>
                    ) : null}
                  </div>
                ) : null}
                <p className="mt-1 text-xs text-ink-400">
                  {issue.reportedBy?.name ?? "Someone"} ·{" "}
                  <LocalTime value={issue.createdAt} format="relative" />
                  {issue.status === "RESOLVED" && issue.resolvedAt ? (
                    <>
                      {" · closed by "}
                      {issue.resolvedBy?.name ?? "someone"}{" "}
                      <LocalTime value={issue.resolvedAt} format="relative" />
                    </>
                  ) : null}
                </p>
              </div>
              {issue.reportedBy ? (
                <Avatar
                  name={issue.reportedBy.name}
                  color={issue.reportedBy.avatarColor}
                  size={28}
                />
              ) : null}
            </div>
          </button>
        ))}
      </div>

      <ReportIssueDialog
        open={reportOpen}
        onClose={() => setReportOpen(false)}
        propertyId={properties?.properties[0]?.id ?? ""}
        onCreated={() => {
          setReportOpen(false);
          mutate();
        }}
      />

      <IssueDetailModal
        issue={detail}
        viewer={viewer}
        onClose={() => setDetail(null)}
        onChanged={() => {
          setDetail(null);
          mutate();
        }}
      />
    </div>
  );
}

function IssueDetailModal({
  issue,
  viewer,
  onClose,
  onChanged,
}: {
  issue: Issue | null;
  viewer: { id: string; role: Role };
  onClose: () => void;
  onChanged: () => void;
}) {
  const [notes, setNotes] = useState("");
  const [proof, setProof] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!issue) return null;

  const update = async (json: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    try {
      // Proof of the fix is recorded as a comment so it keeps its author and
      // timestamp next to the original report.
      if (json.status === "RESOLVED" && proof.length) {
        await api(`/api/issues/${issue.id}/comments`, {
          method: "POST",
          json: { body: notes || "Fixed — photo attached.", photoUrls: proof },
        });
      }
      await api(`/api/issues/${issue.id}`, { method: "PATCH", json });
      onChanged();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "That didn't work");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open onClose={onClose} title={issue.title}>
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <Chip className={SEVERITY_CLASS[issue.severity]}>{SEVERITY_LABEL[issue.severity]}</Chip>
          <Chip className={ISSUE_STATUS_CLASS[issue.status]}>
            {ISSUE_STATUS_LABEL[issue.status]}
          </Chip>
          <Chip className="bg-ink-100 text-ink-600 ring-ink-200">{issue.category}</Chip>
        </div>

        <p className="text-sm text-ink-500">
          <Link href={`/properties/${issue.property.id}`} className="text-brand-600 hover:underline">
            {issue.property.name}
          </Link>
          {" · reported by "}
          {issue.reportedBy?.name ?? "someone"} <LocalTime value={issue.createdAt} format="relative" />
        </p>

        {issue.description ? (
          <p className="whitespace-pre-wrap rounded-lg bg-ink-50 p-3 text-sm text-ink-700">
            {issue.description}
          </p>
        ) : null}

        {issue.photoUrls.length ? <PhotoStrip urls={issue.photoUrls} size={72} /> : null}

        {issue.status !== "RESOLVED" ? (
          <IssueTriage
            issueId={issue.id}
            hasPhotos={issue.photoUrls.length > 0}
            currentSeverity={issue.severity}
            onApplySeverity={(severity) => update({ severity })}
          />
        ) : null}

        {issue.originTask ? (
          <Link
            href={`/tasks/${issue.originTask.id}`}
            className="block rounded-lg border border-ink-200 px-3 py-2 text-sm text-ink-700 hover:bg-ink-50"
          >
            Reported on: {issue.originTask.title} ·{" "}
            <LocalTime value={issue.originTask.scheduledStart} format="date" /> →
          </Link>
        ) : null}

        <p className="text-xs text-ink-500">
          Carried onto {issue._count.carries} visit{issue._count.carries === 1 ? "" : "s"}.
        </p>

        {issue.maintenanceTask ? (
          <Link
            href={`/tasks/${issue.maintenanceTask.id}`}
            className="block rounded-lg border border-clay-200 bg-clay-50 px-3 py-2 text-sm text-clay-900 hover:bg-clay-100"
          >
            Maintenance job — {issue.maintenanceTask.status.toLowerCase().replace("_", " ")} →
          </Link>
        ) : null}

        {issue.status === "RESOLVED" ? (
          <div className="rounded-lg border border-moss-200 bg-moss-50 p-3 text-sm text-moss-900">
            <p className="font-medium">
              Closed by {issue.resolvedBy?.name ?? "someone"}
              {issue.resolvedAt ? (
                <>
                  {" "}
                  <LocalTime value={issue.resolvedAt} format="relative" />
                </>
              ) : null}
            </p>
            {issue.resolutionNotes ? <p>{issue.resolutionNotes}</p> : null}
            <ErrorNote error={error} />
            {viewer.role === "MANAGER" ? (
              <button
                type="button"
                className="mt-2 text-sm font-medium text-moss-800 underline"
                disabled={busy}
                onClick={() => update({ status: "OPEN" })}
              >
                Reopen this issue
              </button>
            ) : null}
          </div>
        ) : (
          <div className="space-y-2 border-t border-ink-100 pt-3">
            <label className="label">Resolution notes</label>
            <textarea
              className="input min-h-16"
              placeholder="What was done?"
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
            />
            <PhotoCapture
              value={proof}
              onChange={setProof}
              max={3}
              label="Photo of the fix"
            />
            <ErrorNote error={error} />
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className="btn-primary"
                disabled={busy}
                onClick={() => update({ status: "RESOLVED", resolutionNotes: notes || undefined })}
              >
                Mark job completed
              </button>
              {issue.status === "OPEN" ? (
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={busy}
                  onClick={() => update({ status: "ACKNOWLEDGED" })}
                >
                  Acknowledge
                </button>
              ) : null}
              {issue.status !== "IN_PROGRESS" ? (
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={busy}
                  onClick={() => update({ status: "IN_PROGRESS" })}
                >
                  Being fixed
                </button>
              ) : null}
              {viewer.role === "MANAGER" ? (
                <select
                  className="input w-auto"
                  value={issue.severity}
                  disabled={busy}
                  onChange={(event) => update({ severity: event.target.value })}
                >
                  {Object.entries(SEVERITY_LABEL).map(([value, label]) => (
                    <option key={value} value={value}>
                      Severity: {label}
                    </option>
                  ))}
                </select>
              ) : null}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
