/**
 * Find a place by name and pick it. Shared by the comparison (areas, projects)
 * and the map (also buildings), so searching works the same everywhere.
 *
 * Picked places show as chips with their real names, never as bare ids.
 */

import { useState } from "react";
import { useEntitySearch, type EntityKind, type EntityRow } from "../core/queries";
import { displayName } from "./displayName";
import { colorForEntity } from "./entityColor";
import { useDebouncedValue } from "./useDebouncedValue";

const KIND_LABEL: Record<EntityKind, string> = {
  area: "areas",
  project: "projects",
  building: "buildings",
};

const EXAMPLE: Record<EntityKind, string> = {
  area: "Find an area, such as Dubai Marina",
  project: "Find a project by name",
  building: "Find a building by name",
};

export function EntityPicker({
  kind,
  entityIds,
  names,
  onAdd,
  onRemove,
  colors = false,
}: {
  kind: EntityKind;
  entityIds: number[];
  names: Map<number, string>;
  onAdd: (id: number, name: string) => void;
  onRemove: (id: number) => void;
  /** Show each place's chart colour on its chip. Only true where a chart uses it. */
  colors?: boolean;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  // One request per pause in typing, not per character.
  const debouncedQuery = useDebouncedValue(query, 300);
  // Nothing is requested until the box is used.
  const { data, isFetching } = useEntitySearch(kind, debouncedQuery, open);
  const results = (data?.items ?? []).filter((r) => !entityIds.includes(r.id));

  function pick(row: EntityRow) {
    onAdd(row.id, row.name_en);
    setQuery("");
    setActive(-1);
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Escape") setOpen(false);
    else if (e.key === "Enter" && results[active]) pick(results[active]);
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setOpen(true);
      const step = e.key === "ArrowDown" ? 1 : -1;
      setActive((i) => Math.max(0, Math.min(results.length - 1, i + step)));
    }
  }

  return (
    <div className="stack" style={{ gap: 10 }}>
      <div
        className="entity-picker"
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
        }}
      >
        <input
          type="text"
          role="combobox"
          aria-expanded={open}
          aria-label={`Search ${KIND_LABEL[kind]}`}
          placeholder={EXAMPLE[kind]}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(-1);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={onKeyDown}
        />
        {open && (query.length > 0 || results.length > 0) ? (
          <div className="entity-picker-menu" role="listbox">
            {isFetching ? <div className="entity-picker-row">Searching…</div> : null}
            {!isFetching && results.length === 0 ? (
              <div className="entity-picker-row">Nothing found. Check the spelling or try a shorter name.</div>
            ) : null}
            {results.map((r, i) => (
              <button
                key={r.id}
                type="button"
                className="entity-picker-row"
                role="option"
                aria-selected={i === active}
                onMouseDown={(e) => e.preventDefault()} // keep the input focused
                onClick={() => pick(r)}
              >
                {displayName(r.name_en)}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      {entityIds.length > 0 ? (
        <div className="chips">
          {entityIds.map((id) => {
            const name = displayName(names.get(id)) || `#${id}`;
            return (
              <span key={id} className="chip">
                {colors ? <span className="chip-swatch" style={{ background: colorForEntity(id) }} /> : null}
                {name}
                <button type="button" aria-label={`Remove ${name}`} onClick={() => onRemove(id)}>
                  ×
                </button>
              </span>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
