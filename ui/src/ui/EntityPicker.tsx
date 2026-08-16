/**
 * Search-and-multi-select for entities, shared by the dashboard's comparison
 * picker (area/project) and the map's Selection filter mode (area/project/
 * building) — one component so both consumers search and pick the same way,
 * per the reasoning `core/queries.ts` already states for `useEntitySearch`.
 *
 * A comparison/selection tool first (several entities is the normal case), so
 * picked entities render as removable chips with real names, never bare ids —
 * an id on its own tells a user nothing about which line/pin is theirs.
 */

import { useRef, useState } from "react";
import { useEntitySearch, type EntityKind, type EntityRow } from "../core/queries";
import { colorForEntity } from "./entityColor";
import { useDebouncedValue } from "./useDebouncedValue";

const KIND_LABEL: Record<EntityKind, string> = {
  area: "areas",
  project: "projects",
  building: "buildings",
};

export function EntityPicker({
  kind,
  entityIds,
  names,
  onAdd,
  onRemove,
}: {
  kind: EntityKind;
  entityIds: number[];
  names: Map<number, string>;
  onAdd: (id: number, name: string) => void;
  onRemove: (id: number) => void;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  // Debounced, unlike this component's dashboard-only predecessor: every
  // keystroke used to fire its own request (React Query dedupes/caches, but
  // it's still one HTTP round trip per character). 300ms matches the
  // listing view's identical search boxes (EntityFilterPicker.tsx).
  const debouncedQuery = useDebouncedValue(query, 300);

  // Search fires only once the box has focus — an idle picker with nothing
  // typed makes no request, which matters most on first load before the user
  // has picked anything at all.
  const { data, isFetching } = useEntitySearch(kind, debouncedQuery, open);
  const results = (data?.items ?? []).filter((r) => !entityIds.includes(r.id));

  function pick(row: EntityRow) {
    onAdd(row.id, row.name_en);
    setQuery("");
  }

  return (
    <div className="stack" style={{ gap: 8 }}>
      <div className="entity-picker" ref={boxRef}>
        <input
          type="text"
          placeholder={`Search ${KIND_LABEL[kind]}…`}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onFocus={() => setOpen(true)}
          onBlur={() => {
            // Delay so a click on a dropdown option registers before the
            // blur closes it — a bare onBlur would fire first and the click
            // would land on nothing.
            window.setTimeout(() => setOpen(false), 150);
          }}
          aria-label={`Search ${KIND_LABEL[kind]}`}
        />
        {open && (query.length > 0 || results.length > 0) ? (
          <div className="entity-picker-menu" role="listbox">
            {isFetching ? <div className="entity-picker-row muted">Searching…</div> : null}
            {!isFetching && results.length === 0 ? (
              <div className="entity-picker-row muted">No matches</div>
            ) : null}
            {results.map((r) => (
              <button
                key={r.id}
                type="button"
                className="entity-picker-row"
                role="option"
                aria-selected={false}
                onMouseDown={(e) => e.preventDefault()} // survive the input's onBlur
                onClick={() => pick(r)}
              >
                {r.name_en}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      {entityIds.length > 0 ? (
        <div className="row" style={{ flexWrap: "wrap" }}>
          {entityIds.map((id) => (
            <span key={id} className="chip">
              <span className="chip-swatch" style={{ background: colorForEntity(id) }} />
              {names.get(id) ?? `#${id}`}
              <button
                type="button"
                aria-label={`Remove ${names.get(id) ?? `#${id}`}`}
                onClick={() => onRemove(id)}
              >
                ×
              </button>
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}
