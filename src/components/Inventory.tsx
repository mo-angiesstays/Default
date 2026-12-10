"use client";

import { useMemo, useState } from "react";
import useSWR from "swr";
import { api, fetcher } from "@/lib/client";
import { Chip, ErrorNote, Field, LocalTime, Modal, Spinner } from "@/components/ui";

/**
 * Property inventory.
 *
 * A manager keeps a list of what should be in each house, room by room. Once a
 * month the cleaner on a job there walks the list and marks each item as here
 * or missing. The property page shows the list, when it was last checked and
 * what was missing; the job page carries the prompt to do the check.
 */

export type InventoryItem = {
  id: string;
  room: string;
  name: string;
  quantity: number;
  notes: string | null;
};

type CheckSummary = {
  id: string;
  period: string;
  notes: string | null;
  itemCount: number;
  missingCount: number;
  createdAt: string;
  taskId: string | null;
  checkedBy: { id: string; name: string } | null;
  lines: { id: string; room: string; name: string; quantity: number; note: string | null }[];
};

type InventoryData = {
  property: { id: string; name: string };
  period: string;
  periodLabel: string;
  items: InventoryItem[];
  due: boolean;
  thisMonth: CheckSummary | null;
  lastCheck: CheckSummary | null;
  checks: CheckSummary[];
};

const inventoryKey = (propertyId: string) => `/api/properties/${propertyId}/inventory`;

function byRoom<T extends { room: string }>(rows: T[]): [string, T[]][] {
  const rooms = new Map<string, T[]>();
  for (const row of rows) {
    const list = rooms.get(row.room);
    if (list) list.push(row);
    else rooms.set(row.room, [row]);
  }
  return [...rooms.entries()];
}

const countLabel = (count: number) => (count === 1 ? "1 item" : `${count} items`);

/** A number in front of these is a size, not a count: "55 inch TV", "12 piece knife set". */
const MEASURE_WORD =
  /^(inch|inches|in|ft|foot|feet|gal|gallon|qt|quart|oz|lb|lbs|l|liter|litre|cup|piece|pc|pcs|slice|slot|drawer|tier|speed|person|pack|pk|watt|w)\b/i;

/**
 * Turns pasted text into items. One item per line; a number in front (or
 * "x4" / "(4)" behind) is how many; a line ending in a colon starts a room.
 */
export function parseInventoryPaste(
  text: string,
  startRoom: string,
): { room: string; name: string; quantity: number }[] {
  let room = startRoom.trim() || "General";
  const items: { room: string; name: string; quantity: number }[] = [];

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/^\s*(?:[-*•▪◦]|\[\s?\])\s+/, "").trim();
    if (!line) continue;

    if (line.endsWith(":") && line.length > 1) {
      room = line.slice(0, -1).trim().slice(0, 60) || room;
      continue;
    }

    let name = line;
    let quantity = 1;
    const leading = line.match(/^(\d{1,3})\s*[x×]?\s+(.+)$/i);
    const trailing = line.match(/^(.+?)\s*(?:[x×]\s*(\d{1,3})|\((\d{1,3})\))$/i);
    if (leading && !MEASURE_WORD.test(leading[2])) {
      quantity = Number(leading[1]);
      name = leading[2];
    } else if (trailing) {
      quantity = Number(trailing[2] ?? trailing[3]);
      name = trailing[1];
    }

    name = name.trim().slice(0, 120);
    if (!name) continue;
    // "wine glasses" and "Hair dryer" in the same list reads as careless.
    name = name[0].toUpperCase() + name.slice(1);
    items.push({ room, name, quantity: Math.min(Math.max(quantity, 1), 999) });
  }
  return items;
}

/* -------------------------------------------------------------------------- */
/* Property page: the list, its history, and the tools to keep it up to date   */
/* -------------------------------------------------------------------------- */

export function InventorySection({ propertyId }: { propertyId: string }) {
  const { data, error, isLoading, mutate } = useSWR<InventoryData>(
    inventoryKey(propertyId),
    fetcher,
  );
  const [adding, setAdding] = useState(false);
  const [checking, setChecking] = useState(false);

  return (
    <section id="inventory" className="card card-pad space-y-3" aria-label="Inventory">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="section-title">
          Inventory{data?.items.length ? ` (${countLabel(data.items.length)})` : ""}
        </h2>
        {data ? (
          <div className="flex flex-wrap gap-2">
            {data.items.length ? (
              <button
                type="button"
                className="btn-secondary px-3 py-1.5"
                onClick={() => setChecking(true)}
              >
                Check now
              </button>
            ) : null}
            <button
              type="button"
              className="btn-primary px-3 py-1.5"
              onClick={() => setAdding(true)}
            >
              Add items
            </button>
          </div>
        ) : null}
      </div>

      {error ? <ErrorNote error={error} /> : null}
      {isLoading && !data ? <Spinner /> : null}

      {data && !data.items.length ? (
        <p className="text-sm text-ink-500">
          No inventory list yet. Add what should be in the house — towels, wine glasses, the
          hair dryer — and the cleaner on the first job each month will be asked to go through
          it and mark anything missing.
        </p>
      ) : null}

      {data?.items.length ? (
        <>
          <CheckStatus data={data} />
          <ItemList propertyId={propertyId} items={data.items} onChanged={() => mutate()} />
          <History checks={data.checks} />
        </>
      ) : null}

      {data ? (
        <AddItemsDialog
          open={adding}
          propertyId={propertyId}
          rooms={[...new Set(data.items.map((item) => item.room))]}
          onClose={() => setAdding(false)}
          onAdded={() => {
            setAdding(false);
            mutate();
          }}
        />
      ) : null}

      {data && checking ? (
        <InventoryCheckDialog
          propertyId={propertyId}
          propertyName={data.property.name}
          periodLabel={data.periodLabel}
          items={data.items}
          onClose={() => setChecking(false)}
          onDone={() => {
            setChecking(false);
            mutate();
          }}
        />
      ) : null}
    </section>
  );
}

function CheckStatus({ data }: { data: InventoryData }) {
  const last = data.lastCheck;

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {data.thisMonth ? (
          <Chip className="bg-moss-50 text-moss-700 ring-moss-200">
            Checked for {data.periodLabel}
          </Chip>
        ) : (
          <Chip className="bg-ochre-50 text-ochre-800 ring-ochre-200">
            Not checked yet for {data.periodLabel}
          </Chip>
        )}
        {last ? (
          <span className="text-ink-500">
            Last checked <LocalTime value={last.createdAt} format="date" /> by{" "}
            {last.checkedBy?.name ?? "someone"} —{" "}
            {last.missingCount ? `${last.missingCount} missing` : "everything there"}
          </span>
        ) : (
          <span className="text-ink-500">Nobody has checked it yet.</span>
        )}
      </div>

      {!data.thisMonth ? (
        <p className="text-xs text-ink-400">
          The cleaner on the next job here will be asked to do it.
        </p>
      ) : null}

      {last && (last.missingCount || last.notes) ? (
        <div
          className={`rounded-xl border p-3 ${
            last.missingCount ? "border-rust-200 bg-rust-50/60" : "border-ink-100 bg-ink-50/60"
          }`}
        >
          {last.missingCount ? (
            <>
              <p className="text-sm font-medium text-rust-700">Missing at the last check</p>
              <MissingLines lines={last.lines} />
            </>
          ) : null}
          {last.notes ? (
            <p className={`text-sm text-ink-700 ${last.missingCount ? "mt-2" : ""}`}>
              <span className="text-ink-500">Note from {last.checkedBy?.name ?? "the check"}:</span>{" "}
              {last.notes}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function MissingLines({ lines }: { lines: CheckSummary["lines"] }) {
  return (
    <ul className="mt-1 space-y-0.5 text-sm text-ink-800">
      {lines.map((line) => (
        <li key={line.id}>
          {line.name}
          {line.quantity > 1 ? <span className="text-ink-500"> ×{line.quantity}</span> : null}
          <span className="text-ink-400"> · {line.room}</span>
          {line.note ? <span className="text-ink-600"> — {line.note}</span> : null}
        </li>
      ))}
    </ul>
  );
}

function ItemList({
  propertyId,
  items,
  onChanged,
}: {
  propertyId: string;
  items: InventoryItem[];
  onChanged: () => void;
}) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const rooms = byRoom(items);

  return (
    <div className="grid gap-x-6 gap-y-4 md:grid-cols-2">
      {rooms.map(([room, list]) => (
        <div key={room}>
          <p className="text-xs font-semibold uppercase tracking-wide text-ink-400">
            {room} <span className="font-normal">· {list.length}</span>
          </p>
          <ul className="divide-y divide-ink-100">
            {list.map((item) =>
              editingId === item.id ? (
                <EditItemRow
                  key={item.id}
                  propertyId={propertyId}
                  item={item}
                  onClose={() => setEditingId(null)}
                  onSaved={() => {
                    setEditingId(null);
                    onChanged();
                  }}
                />
              ) : (
                <li key={item.id} className="flex items-center gap-2 py-1.5">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm text-ink-900">
                      {item.name}
                      {item.quantity > 1 ? (
                        <span className="text-ink-500"> ×{item.quantity}</span>
                      ) : null}
                    </p>
                    {item.notes ? <p className="text-xs text-ink-400">{item.notes}</p> : null}
                  </div>
                  <button
                    type="button"
                    className="btn-ghost shrink-0 px-2 py-1 text-xs"
                    onClick={() => setEditingId(item.id)}
                    aria-label={`Edit ${item.name}`}
                  >
                    Edit
                  </button>
                </li>
              ),
            )}
          </ul>
        </div>
      ))}
    </div>
  );
}

function EditItemRow({
  propertyId,
  item,
  onClose,
  onSaved,
}: {
  propertyId: string;
  item: InventoryItem;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [form, setForm] = useState({
    room: item.room,
    name: item.name,
    quantity: String(item.quantity),
    notes: item.notes ?? "",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const url = `${inventoryKey(propertyId)}/${item.id}`;

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't save");
      setBusy(false);
    }
  };

  const save = () =>
    run(() =>
      api(url, {
        method: "PATCH",
        json: {
          room: form.room,
          name: form.name,
          quantity: Math.max(1, Math.round(Number(form.quantity)) || 1),
          notes: form.notes,
        },
      }),
    );

  return (
    <li className="space-y-2 py-2">
      <div className="grid grid-cols-[1fr_4.5rem] gap-2">
        <input
          className="input"
          aria-label="Item name"
          value={form.name}
          onChange={(event) => setForm({ ...form, name: event.target.value })}
        />
        <input
          className="input"
          aria-label="How many"
          type="number"
          min={1}
          max={999}
          inputMode="numeric"
          value={form.quantity}
          onChange={(event) => setForm({ ...form, quantity: event.target.value })}
        />
      </div>
      <div className="grid grid-cols-2 gap-2">
        <input
          className="input"
          aria-label="Room"
          placeholder="Room"
          value={form.room}
          onChange={(event) => setForm({ ...form, room: event.target.value })}
        />
        <input
          className="input"
          aria-label="Note"
          placeholder="Note (optional)"
          value={form.notes}
          onChange={(event) => setForm({ ...form, notes: event.target.value })}
        />
      </div>
      {error ? <p className="text-xs text-rust-600">{error}</p> : null}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="btn-primary px-3 py-1.5"
          disabled={busy || !form.name.trim() || !form.room.trim()}
          onClick={save}
        >
          Save
        </button>
        <button type="button" className="btn-ghost px-3 py-1.5" disabled={busy} onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="btn-ghost ml-auto px-3 py-1.5 text-rust-600 hover:text-rust-700"
          disabled={busy}
          onClick={() => {
            if (window.confirm(`Take "${item.name}" off the inventory list?`)) {
              run(() => api(url, { method: "DELETE" }));
            }
          }}
        >
          Remove
        </button>
      </div>
    </li>
  );
}

function History({ checks }: { checks: CheckSummary[] }) {
  if (checks.length < 2) return null;

  return (
    <details className="text-sm">
      <summary className="cursor-pointer text-ink-500 hover:text-ink-700">Earlier checks</summary>
      <ul className="mt-2 space-y-2">
        {checks.slice(1).map((check) => (
          <li key={check.id} className="rounded-lg border border-ink-100 p-2">
            <p className="text-ink-700">
              <LocalTime value={check.createdAt} format="date" /> ·{" "}
              {check.checkedBy?.name ?? "someone"} ·{" "}
              {check.missingCount
                ? `${check.missingCount} of ${check.itemCount} missing`
                : `all ${check.itemCount} there`}
            </p>
            {check.lines.length ? <MissingLines lines={check.lines} /> : null}
            {check.notes ? <p className="mt-1 text-xs text-ink-500">{check.notes}</p> : null}
          </li>
        ))}
      </ul>
    </details>
  );
}

function AddItemsDialog({
  open,
  propertyId,
  rooms,
  onClose,
  onAdded,
}: {
  open: boolean;
  propertyId: string;
  rooms: string[];
  onClose: () => void;
  onAdded: () => void;
}) {
  const [room, setRoom] = useState("");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const parsed = useMemo(() => parseInventoryPaste(text, room), [text, room]);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await api(inventoryKey(propertyId), { method: "POST", json: { items: parsed } });
      setText("");
      setRoom("");
      onAdded();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't save");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Add inventory items">
      <div className="space-y-4">
        <Field label="Room" hint="Leave empty to file them under General.">
          <input
            className="input"
            list="inventory-rooms"
            placeholder="Kitchen"
            value={room}
            onChange={(event) => setRoom(event.target.value)}
          />
          <datalist id="inventory-rooms">
            {rooms.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
        </Field>

        <Field
          label="Items"
          hint="One per line. Put the number first when there is more than one. To paste a whole house at once, put each room name on its own line ending with a colon."
        >
          <textarea
            className="input min-h-40 font-mono"
            aria-label="Items"
            placeholder={"4 wine glasses\n8 dinner plates\nCoffee maker\n\nBathroom:\n6 bath towels\nHair dryer"}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        </Field>

        {parsed.length ? (
          <div className="rounded-xl border border-ink-100 bg-ink-50/60 p-3">
            <p className="text-xs font-medium uppercase tracking-wide text-ink-500">
              Will add {countLabel(parsed.length)}
            </p>
            <div className="mt-1 max-h-40 space-y-1.5 overflow-y-auto text-sm">
              {byRoom(parsed).map(([name, list]) => (
                <p key={name} className="text-ink-800">
                  <span className="text-ink-500">{name}:</span>{" "}
                  {list
                    .map((item) => (item.quantity > 1 ? `${item.name} ×${item.quantity}` : item.name))
                    .join(", ")}
                </p>
              ))}
            </div>
          </div>
        ) : null}

        {error ? <p className="text-sm text-rust-600">{error}</p> : null}

        <div className="flex justify-end gap-2">
          <button type="button" className="btn-ghost" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button
            type="button"
            className="btn-primary"
            disabled={busy || !parsed.length}
            onClick={save}
          >
            {busy ? "Adding…" : parsed.length ? `Add ${countLabel(parsed.length)}` : "Add"}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/* -------------------------------------------------------------------------- */
/* The check itself: used from a job by the cleaner, or by a manager any time  */
/* -------------------------------------------------------------------------- */

type Answer = { status: "PRESENT" | "MISSING"; note: string };

export function InventoryCheckDialog({
  propertyId,
  propertyName,
  periodLabel,
  items,
  taskId,
  onClose,
  onDone,
}: {
  propertyId: string;
  propertyName: string;
  periodLabel: string;
  items: InventoryItem[];
  taskId?: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const [answers, setAnswers] = useState<Record<string, Answer>>({});
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const answered = items.filter((item) => answers[item.id]).length;
  const missing = items.filter((item) => answers[item.id]?.status === "MISSING").length;
  const left = items.length - answered;

  const set = (id: string, status: Answer["status"]) =>
    setAnswers((current) => ({ ...current, [id]: { status, note: current[id]?.note ?? "" } }));

  const markRestHere = () =>
    setAnswers((current) => {
      const next = { ...current };
      for (const item of items) {
        if (!next[item.id]) next[item.id] = { status: "PRESENT", note: "" };
      }
      return next;
    });

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await api(`${inventoryKey(propertyId)}/checks`, {
        method: "POST",
        json: {
          taskId,
          notes,
          lines: items.map((item) => ({
            itemId: item.id,
            status: answers[item.id].status,
            note: answers[item.id].status === "MISSING" ? answers[item.id].note : null,
          })),
        },
      });
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't send. Try again.");
      setBusy(false);
    }
  };

  return (
    <Modal open onClose={onClose} title={`Inventory check — ${propertyName}`} wide>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-ink-600">
            {periodLabel}. Mark each item as here or missing.
          </p>
          {left ? (
            <button type="button" className="btn-secondary px-3 py-1.5" onClick={markRestHere}>
              Mark the other {left} as here
            </button>
          ) : null}
        </div>

        {byRoom(items).map(([room, list]) => (
          <div key={room}>
            <p className="text-xs font-semibold uppercase tracking-wide text-ink-400">{room}</p>
            <ul className="divide-y divide-ink-100">
              {list.map((item) => {
                const answer = answers[item.id];
                return (
                  <li key={item.id} className="py-2" data-item={item.name}>
                    <div className="flex items-center gap-3">
                      <div className="min-w-0 flex-1">
                        <p className="text-sm text-ink-900">
                          {item.name}
                          {item.quantity > 1 ? (
                            <span className="text-ink-500"> ×{item.quantity}</span>
                          ) : null}
                        </p>
                        {item.notes ? (
                          <p className="text-xs text-ink-400">{item.notes}</p>
                        ) : null}
                      </div>
                      <div
                        className="flex shrink-0 overflow-hidden rounded-xl border border-ink-200"
                        role="group"
                        aria-label={item.name}
                      >
                        <button
                          type="button"
                          aria-pressed={answer?.status === "PRESENT"}
                          onClick={() => set(item.id, "PRESENT")}
                          className={`px-3 py-2 text-sm font-medium transition-colors ${
                            answer?.status === "PRESENT"
                              ? "bg-moss-600 text-white"
                              : "bg-white text-ink-600 hover:bg-ink-50"
                          }`}
                        >
                          Here
                        </button>
                        <button
                          type="button"
                          aria-pressed={answer?.status === "MISSING"}
                          onClick={() => set(item.id, "MISSING")}
                          className={`border-l border-ink-200 px-3 py-2 text-sm font-medium transition-colors ${
                            answer?.status === "MISSING"
                              ? "bg-rust-600 text-white"
                              : "bg-white text-ink-600 hover:bg-ink-50"
                          }`}
                        >
                          Missing
                        </button>
                      </div>
                    </div>
                    {answer?.status === "MISSING" ? (
                      <input
                        className="input mt-2"
                        aria-label={`Note about ${item.name}`}
                        placeholder={
                          item.quantity > 1
                            ? `How many are left? e.g. only 2 of ${item.quantity}`
                            : "Anything to add? (optional)"
                        }
                        maxLength={300}
                        value={answer.note}
                        onChange={(event) =>
                          setAnswers((current) => ({
                            ...current,
                            [item.id]: { status: "MISSING", note: event.target.value },
                          }))
                        }
                      />
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}

        <div>
          <label className="label" htmlFor="inventory-check-notes">
            Notes (optional)
          </label>
          <textarea
            id="inventory-check-notes"
            className="input min-h-16"
            placeholder="Anything broken, worn out or running low"
            maxLength={1000}
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
          />
        </div>

        {error ? <p className="text-sm text-rust-600">{error}</p> : null}

        <div className="sticky bottom-0 -mx-5 -mb-5 flex items-center justify-between gap-3 border-t border-ink-200 bg-white px-5 py-3">
          <p className="text-sm text-ink-500">
            {left
              ? `${answered} of ${items.length} marked`
              : missing
                ? `${missing} missing`
                : "Everything is here"}
          </p>
          <button type="button" className="btn-primary" disabled={busy || left > 0} onClick={submit}>
            {busy ? "Sending…" : "Send check"}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/**
 * On a job: asks whoever is working it to do this month's check, when the
 * property has an inventory list and nobody has been through it this month.
 */
export function InventoryCheckCard({
  propertyId,
  taskId,
  canWork,
}: {
  propertyId: string;
  taskId: string;
  canWork: boolean;
}) {
  // People who can't work the job may not be allowed to see the list at all.
  const { data, mutate } = useSWR<InventoryData>(
    canWork ? inventoryKey(propertyId) : null,
    fetcher,
    { shouldRetryOnError: false },
  );
  const [open, setOpen] = useState(false);

  if (!data || !data.items.length) return null;

  const doneHere = data.thisMonth?.taskId === taskId ? data.thisMonth : null;
  if (!data.due && !doneHere) return null;

  if (doneHere) {
    return (
      <section
        className="card card-pad flex flex-wrap items-center gap-2 text-sm"
        aria-label="Inventory check"
      >
        <Chip className="bg-moss-50 text-moss-700 ring-moss-200">Inventory checked</Chip>
        <span className="text-ink-600">
          {doneHere.checkedBy?.name ?? "Someone"} went through all{" "}
          {countLabel(doneHere.itemCount)} —{" "}
          {doneHere.missingCount ? `${doneHere.missingCount} missing` : "everything there"}.
        </span>
      </section>
    );
  }

  return (
    <section
      className="card card-pad space-y-2 border-brand-200 bg-brand-50/50"
      aria-label="Inventory check"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="section-title">Monthly inventory check</h2>
          <p className="text-sm text-ink-600">
            This house hasn&apos;t been checked for {data.periodLabel} yet. Go through the{" "}
            {countLabel(data.items.length)} and mark anything missing.
          </p>
        </div>
        <button type="button" className="btn-primary shrink-0" onClick={() => setOpen(true)}>
          Start check
        </button>
      </div>

      {open ? (
        <InventoryCheckDialog
          propertyId={propertyId}
          propertyName={data.property.name}
          periodLabel={data.periodLabel}
          items={data.items}
          taskId={taskId}
          onClose={() => {
            setOpen(false);
            // Somebody else may have finished it while this was open.
            mutate();
          }}
          onDone={() => {
            setOpen(false);
            mutate();
          }}
        />
      ) : null}
    </section>
  );
}
