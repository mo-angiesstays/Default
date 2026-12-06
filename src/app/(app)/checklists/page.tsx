"use client";

import { useState } from "react";
import useSWR from "swr";
import { api, fetcher } from "@/lib/client";
import { EmptyState, ErrorNote, Field, Modal, Spinner } from "@/components/ui";
import {
  ChecklistItemsEditor,
  toItems,
  toSections,
  type EditorSection,
} from "@/components/ChecklistItemsEditor";

type Item = {
  id?: string;
  section: string;
  title: string;
  description: string | null;
  position: number;
  required: boolean;
  photoRequired: boolean;
};

type Template = {
  id: string;
  name: string;
  type: string;
  description: string | null;
  propertyId: string | null;
  active: boolean;
  property: { id: string; name: string } | null;
  items: Item[];
};

const TYPE_LABEL: Record<string, string> = {
  TURNOVER: "Turnover",
  DEEP_CLEAN: "Monthly deep clean",
  MAINTENANCE: "Maintenance",
  INSPECTION: "Inspection",
  CUSTOM: "Custom",
};

export default function ChecklistsPage() {
  const { data, error, isLoading, mutate } = useSWR<{ templates: Template[] }>(
    "/api/checklists?includeInactive=false",
    fetcher,
  );
  const [editing, setEditing] = useState<Template | "new" | null>(null);

  const templates = data?.templates ?? [];
  const globals = templates.filter((template) => !template.propertyId);
  const perProperty = templates.filter((template) => template.propertyId);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold text-ink-900">Checklists</h1>
          <p className="text-sm text-ink-500">
            A property-specific checklist overrides the global one of the same type.
          </p>
        </div>
        <button type="button" className="btn-primary" onClick={() => setEditing("new")}>
          + New checklist
        </button>
      </div>

      <ErrorNote error={error} />
      {isLoading ? <Spinner /> : null}
      {!isLoading && !templates.length ? (
        <EmptyState
          title="No checklists yet"
          body="Create a global turnover checklist and a monthly deep-clean checklist to start."
        />
      ) : null}

      {[
        { title: "Global defaults", list: globals },
        { title: "Property-specific", list: perProperty },
      ]
        .filter((group) => group.list.length)
        .map((group) => (
          <section key={group.title} className="space-y-2">
            <h2 className="section-title">{group.title}</h2>
            <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
              {group.list.map((template) => (
                <button
                  key={template.id}
                  type="button"
                  onClick={() => setEditing(template)}
                  className="card card-pad text-left transition-shadow hover:shadow-md"
                >
                  <p className="chip mb-1.5 bg-ink-100 text-ink-600 ring-ink-200">
                    {TYPE_LABEL[template.type] ?? template.type}
                  </p>
                  <p className="font-medium text-ink-900">{template.name}</p>
                  {template.property ? (
                    <p className="text-sm text-ink-500">{template.property.name}</p>
                  ) : null}
                  <p className="mt-1 text-xs text-ink-400">
                    {template.items.length} item{template.items.length === 1 ? "" : "s"} ·{" "}
                    {new Set(template.items.map((item) => item.section)).size} section
                    {new Set(template.items.map((item) => item.section)).size === 1 ? "" : "s"}
                  </p>
                </button>
              ))}
            </div>
          </section>
        ))}

      {editing ? (
        <ChecklistEditor
          template={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            mutate();
          }}
        />
      ) : null}
    </div>
  );
}

function ChecklistEditor({
  template,
  onClose,
  onSaved,
}: {
  template: Template | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { data: properties } = useSWR<{ properties: { id: string; name: string }[] }>(
    "/api/properties",
    fetcher,
  );

  const [name, setName] = useState(template?.name ?? "");
  const [type, setType] = useState(template?.type ?? "TURNOVER");
  const [propertyId, setPropertyId] = useState(template?.propertyId ?? "");
  const [sections, setSections] = useState<EditorSection[]>(() =>
    toSections(template?.items ?? []),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const payload = {
        name,
        type,
        propertyId: propertyId || null,
        items: toItems(sections),
      };
      if (template) {
        await api(`/api/checklists/${template.id}`, { method: "PATCH", json: payload });
      } else {
        await api("/api/checklists", { method: "POST", json: payload });
      }
      onSaved();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save the checklist");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open onClose={onClose} title={template ? "Edit checklist" : "New checklist"} wide>
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Name">
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Type">
            <select className="input" value={type} onChange={(e) => setType(e.target.value)}>
              {Object.entries(TYPE_LABEL).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Applies to">
            <select
              className="input"
              value={propertyId}
              onChange={(e) => setPropertyId(e.target.value)}
            >
              <option value="">Every property (global default)</option>
              {properties?.properties.map((property) => (
                <option key={property.id} value={property.id}>
                  {property.name}
                </option>
              ))}
            </select>
          </Field>
        </div>

        <p className="rounded-lg bg-ink-50 p-3 text-xs text-ink-600">
          Drag an item by the dots on its left to move it, within a section or into another one.
          To move a whole section (all of Kitchen, say), drag the dots beside its name or use
          its arrows.
          Tasks keep their own copy of these items, so editing a checklist never changes work
          that&apos;s already out with a cleaner.
        </p>

        <div>
          <ChecklistItemsEditor sections={sections} setSections={setSections} />
        </div>

        <ErrorNote error={error} />
        <div className="flex justify-end gap-2 border-t border-ink-100 pt-3">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn-primary" disabled={busy || !name} onClick={save}>
            {busy ? "Saving…" : "Save checklist"}
          </button>
        </div>
      </div>
    </Modal>
  );
}
