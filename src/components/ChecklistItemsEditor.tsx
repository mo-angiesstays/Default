"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  getFirstCollision,
  pointerWithin,
  rectIntersection,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
  type UniqueIdentifier,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Toggle } from "@/components/ui";

/**
 * The item list of a checklist, grouped into sections, reordered by dragging.
 *
 * Grab the handle on the left of an item and drop it anywhere: higher or lower
 * in its own section, or into another one. The handle also works from the
 * keyboard (space to pick up, arrows to move, space to drop) and by touch.
 *
 * Sections are held as their own objects with their own ids rather than
 * derived from the items' section names. Deriving them meant two sections
 * merged for good the moment their names matched, which happened halfway
 * through retyping one: shortening "Bathrooms" to rename it passed through
 * "Bath", and if a "Bath" section existed the two became one.
 */

export type EditorItem = {
  key: string;
  title: string;
  description: string | null;
  required: boolean;
  photoRequired: boolean;
};

export type EditorSection = { key: string; name: string; items: EditorItem[] };

let counter = 0;
export function newKey(prefix: string): string {
  counter += 1;
  return `${prefix}-${Date.now().toString(36)}-${counter}`;
}

/** Groups a saved, flat item list into sections, in the order they first appear. */
export function toSections(
  items: {
    section: string;
    title: string;
    description: string | null;
    position: number;
    required: boolean;
    photoRequired: boolean;
  }[],
): EditorSection[] {
  const sections: EditorSection[] = [];
  for (const item of [...items].sort((a, b) => a.position - b.position)) {
    let section = sections.find((candidate) => candidate.name === item.section);
    if (!section) {
      section = { key: newKey("section"), name: item.section, items: [] };
      sections.push(section);
    }
    section.items.push({
      key: newKey("item"),
      title: item.title,
      description: item.description,
      required: item.required,
      photoRequired: item.photoRequired,
    });
  }
  return sections;
}

/** The flat list the API stores: every titled item, numbered top to bottom. */
export function toItems(sections: EditorSection[]) {
  return sections
    .flatMap((section) =>
      section.items
        .filter((item) => item.title.trim())
        .map((item) => ({
          section: section.name.trim() || "General",
          title: item.title.trim(),
          description: item.description?.trim() || null,
          required: item.required,
          photoRequired: item.photoRequired,
        })),
    )
    .map((item, position) => ({ ...item, position }));
}

function blankItem(): EditorItem {
  return {
    key: newKey("item"),
    title: "",
    description: null,
    required: true,
    photoRequired: false,
  };
}

export function ChecklistItemsEditor({
  sections,
  setSections,
}: {
  sections: EditorSection[];
  setSections: React.Dispatch<React.SetStateAction<EditorSection[]>>;
}) {
  const [activeKey, setActiveKey] = useState<UniqueIdentifier | null>(null);
  // What the list looked like when the drag began, to put back if it is cancelled.
  const beforeDrag = useRef<EditorSection[] | null>(null);
  const lastOverId = useRef<UniqueIdentifier | null>(null);
  const movedSection = useRef(false);

  const sectionsRef = useRef(sections);
  sectionsRef.current = sections;

  const sensors = useSensors(
    // A few pixels of travel before a drag starts, so a tap on the handle
    // doesn't lift the item.
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  // Moving an item into another section shifts the layout under the pointer.
  // Until the next frame the old measurements are stale, and without this the
  // item can flip back and forth between two sections.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      movedSection.current = false;
    });
    return () => cancelAnimationFrame(frame);
  }, [sections]);

  const collisionDetection: CollisionDetection = useCallback(
    (args) => {
      // The pointer is what the person is aiming with; fall back to overlap
      // for keyboard dragging, which has no pointer.
      const underPointer = pointerWithin(args);
      const hits = underPointer.length ? underPointer : rectIntersection(args);
      let overId = getFirstCollision(hits, "id");

      if (overId != null) {
        const section = sectionsRef.current.find((candidate) => candidate.key === overId);
        if (section?.items.length) {
          // Over a section's own space (its heading, the gap below its last
          // item): aim at whichever of its items is nearest.
          const nearest = closestCenter({
            ...args,
            droppableContainers: args.droppableContainers.filter((container) =>
              section.items.some((item) => item.key === container.id),
            ),
          })[0]?.id;
          if (nearest != null) overId = nearest;
        }
        lastOverId.current = overId;
        return [{ id: overId }];
      }

      if (movedSection.current) lastOverId.current = activeKey;
      return lastOverId.current != null ? [{ id: lastOverId.current }] : [];
    },
    [activeKey],
  );

  const sectionOf = (list: EditorSection[], id: UniqueIdentifier) =>
    list.find((section) => section.key === id) ??
    list.find((section) => section.items.some((item) => item.key === id));

  const onDragStart = ({ active }: DragStartEvent) => {
    setActiveKey(active.id);
    beforeDrag.current = sections;
  };

  // Crossing into another section happens while the drag is still in the air,
  // so the item is seen sitting in its new place before it is dropped.
  const onDragOver = ({ active, over }: DragOverEvent) => {
    if (!over) return;
    setSections((current) => {
      const from = sectionOf(current, active.id);
      const to = sectionOf(current, over.id);
      if (!from || !to || from.key === to.key) return current;

      const item = from.items.find((candidate) => candidate.key === active.id);
      if (!item) return current;

      const overIndex = to.items.findIndex((candidate) => candidate.key === over.id);
      let index = to.items.length;
      if (overIndex >= 0) {
        const translated = active.rect.current.translated;
        const below = translated ? translated.top > over.rect.top + over.rect.height : false;
        index = overIndex + (below ? 1 : 0);
      }

      movedSection.current = true;
      return current.map((section) => {
        if (section.key === from.key) {
          return { ...section, items: section.items.filter((c) => c.key !== item.key) };
        }
        if (section.key === to.key) {
          return {
            ...section,
            items: [...section.items.slice(0, index), item, ...section.items.slice(index)],
          };
        }
        return section;
      });
    });
  };

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    setActiveKey(null);
    beforeDrag.current = null;
    if (!over) return;
    setSections((current) => {
      const section = sectionOf(current, active.id);
      if (!section || sectionOf(current, over.id)?.key !== section.key) return current;
      const from = section.items.findIndex((item) => item.key === active.id);
      const to = section.items.findIndex((item) => item.key === over.id);
      if (from < 0 || to < 0 || from === to) return current;
      return current.map((candidate) =>
        candidate.key === section.key
          ? { ...candidate, items: arrayMove(candidate.items, from, to) }
          : candidate,
      );
    });
  };

  const onDragCancel = () => {
    if (beforeDrag.current) setSections(beforeDrag.current);
    beforeDrag.current = null;
    setActiveKey(null);
  };

  const patchSection = (key: string, patch: (section: EditorSection) => EditorSection) =>
    setSections((current) => current.map((section) => (section.key === key ? patch(section) : section)));

  const patchItem = (sectionKey: string, itemKey: string, patch: Partial<EditorItem>) =>
    patchSection(sectionKey, (section) => ({
      ...section,
      items: section.items.map((item) => (item.key === itemKey ? { ...item, ...patch } : item)),
    }));

  const activeItem =
    activeKey == null
      ? null
      : sections.flatMap((section) => section.items).find((item) => item.key === activeKey) ?? null;

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collisionDetection}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragEnd={onDragEnd}
      onDragCancel={onDragCancel}
    >
      <div className="space-y-4">
        {sections.map((section) => (
          <SectionBlock
            key={section.key}
            section={section}
            onRename={(name) => patchSection(section.key, (current) => ({ ...current, name }))}
            onAdd={() =>
              patchSection(section.key, (current) => ({
                ...current,
                items: [...current.items, blankItem()],
              }))
            }
            onRemoveSection={() =>
              setSections((current) => current.filter((candidate) => candidate.key !== section.key))
            }
            onPatchItem={(itemKey, patch) => patchItem(section.key, itemKey, patch)}
            onRemoveItem={(itemKey) =>
              patchSection(section.key, (current) => ({
                ...current,
                items: current.items.filter((item) => item.key !== itemKey),
              }))
            }
          />
        ))}
      </div>

      <button
        type="button"
        className="btn-secondary mt-4"
        onClick={() =>
          setSections((current) => [
            ...current,
            { key: newKey("section"), name: `Section ${current.length + 1}`, items: [blankItem()] },
          ])
        }
      >
        + Add a section
      </button>

      {typeof document === "undefined"
        ? null
        : createPortal(
            <DragOverlay>
              {activeItem ? (
                <div className="flex cursor-grabbing items-center gap-2 rounded-lg border border-brand-300 bg-white px-3 py-2.5 text-sm text-ink-900 shadow-lg">
                  <Grip />
                  <span className="truncate">{activeItem.title || "New item"}</span>
                </div>
              ) : null}
            </DragOverlay>,
            document.body,
          )}
    </DndContext>
  );
}

function SectionBlock({
  section,
  onRename,
  onAdd,
  onRemoveSection,
  onPatchItem,
  onRemoveItem,
}: {
  section: EditorSection;
  onRename: (name: string) => void;
  onAdd: () => void;
  onRemoveSection: () => void;
  onPatchItem: (itemKey: string, patch: Partial<EditorItem>) => void;
  onRemoveItem: (itemKey: string) => void;
}) {
  // The section itself is a drop target, so an item can be dropped into one
  // that has been emptied.
  const { setNodeRef, isOver } = useDroppable({ id: section.key });

  return (
    <div ref={setNodeRef} className="space-y-2">
      <input
        className="input font-semibold"
        aria-label="Section name"
        value={section.name}
        onChange={(event) => onRename(event.target.value)}
      />

      <SortableContext
        items={section.items.map((item) => item.key)}
        strategy={verticalListSortingStrategy}
      >
        {section.items.map((item) => (
          <ItemRow
            key={item.key}
            item={item}
            onPatch={(patch) => onPatchItem(item.key, patch)}
            onRemove={() => onRemoveItem(item.key)}
          />
        ))}
      </SortableContext>

      {section.items.length ? null : (
        <div
          className={`rounded-lg border border-dashed px-3 py-4 text-center text-xs ${
            isOver ? "border-brand-400 bg-brand-50 text-brand-800" : "border-ink-200 text-ink-400"
          }`}
        >
          Nothing in this section. Drop an item here or add one. An empty section is not saved.
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-secondary" onClick={onAdd}>
          + Add item to {section.name || "this section"}
        </button>
        {section.items.length ? null : (
          <button type="button" className="btn-ghost text-sm" onClick={onRemoveSection}>
            Remove section
          </button>
        )}
      </div>
    </div>
  );
}

function ItemRow({
  item,
  onPatch,
  onRemove,
}: {
  item: EditorItem;
  onPatch: (patch: Partial<EditorItem>) => void;
  onRemove: () => void;
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({ id: item.key });

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={`flex items-start gap-2 rounded-lg border p-2 ${
        isDragging ? "border-brand-300 bg-brand-50 opacity-40" : "border-ink-100 bg-white"
      }`}
    >
      {/* Only the handle starts a drag, so the text boxes still select and type normally. */}
      <button
        type="button"
        ref={setActivatorNodeRef}
        {...attributes}
        {...listeners}
        aria-label={`Drag to reorder: ${item.title || "new item"}`}
        title="Drag to reorder"
        className="mt-1.5 flex h-8 w-6 shrink-0 cursor-grab touch-none items-center justify-center rounded text-ink-300 hover:bg-ink-100 hover:text-ink-600 active:cursor-grabbing"
      >
        <Grip />
      </button>
      <div className="min-w-0 flex-1 space-y-1.5">
        <input
          className="input"
          placeholder="What to do"
          value={item.title}
          onChange={(event) => onPatch({ title: event.target.value })}
        />
        <input
          className="input text-sm"
          placeholder="Extra detail (optional)"
          value={item.description ?? ""}
          onChange={(event) => onPatch({ description: event.target.value || null })}
        />
        <div className="flex flex-wrap gap-4">
          <Toggle
            checked={item.required}
            onChange={(value) => onPatch({ required: value })}
            label="Required to finish"
          />
          <Toggle
            checked={item.photoRequired}
            onChange={(value) => onPatch({ photoRequired: value })}
            label="Photo expected"
          />
        </div>
      </div>
      <button
        type="button"
        className="btn-ghost px-2 py-1"
        aria-label={`Remove item: ${item.title || "new item"}`}
        onClick={onRemove}
      >
        ✕
      </button>
    </div>
  );
}

/** The six-dot handle. */
function Grip() {
  return (
    <svg width="12" height="18" viewBox="0 0 12 18" fill="currentColor" aria-hidden>
      {[3, 9, 15].flatMap((y) => [3, 9].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.6" />))}
    </svg>
  );
}
