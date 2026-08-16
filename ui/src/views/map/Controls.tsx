/**
 * The controls overlay: every knob in `state.map` except the camera (which
 * is driven by the map itself, see MapView's `moveend` handler) and the
 * three `selected*Id` fields (driven by clicks, see DetailPanel).
 *
 * Every control here dispatches `map/set` directly, its value always exactly
 * what's in ViewState — which is what makes a shared URL reproduce the same
 * panel. The one exception is whether the panel itself is folded: that's
 * transient UI chrome, not part of what's being shown, so it's ordinary
 * local state (`useCollapse`) rather than another ViewState field.
 *
 * `filterMode` adds a second body under the same fields rather than
 * replacing them: semantics, usage, and the date range are meaningful in
 * BOTH modes (task ask: "toggle sales/rental stats and choose the time range"
 * for the selected entities too), so only the "which entities are shown" part
 * — the Selection picker — is what the mode toggle actually swaps in.
 */

import { useUsages, type EntityKind } from "../../core/queries";
import { useStore } from "../../core/store";
import {
  MAP_ENCODINGS,
  MAP_FILTER_MODES,
  MAP_GRANULARITIES,
  MAP_SEMANTICS,
  MAX_SELECTED_IDS,
  type MapEncoding,
  type MapFilterMode,
  type MapGranularity,
  type MapSemantics,
} from "../../core/viewstate";
import { CollapseToggle, DateField, Field, useCollapse } from "../../ui/components";
import { EntityPicker } from "../../ui/EntityPicker";
import { granularityToEntityKind } from "./styling";

const SEMANTICS_LABEL: Record<MapSemantics, string> = {
  sales: "Sales",
  rents: "Rents",
  yield: "Yield",
};

const GRANULARITY_LABEL: Record<MapGranularity, string> = {
  areas: "Areas",
  projects: "Projects",
  buildings: "Buildings",
};

const ENCODING_LABEL: Record<MapEncoding, string> = {
  color: "Colour",
  height: "Height (3D)",
};

const FILTER_MODE_LABEL: Record<MapFilterMode, string> = {
  all: "Filters",
  selected: "Selection",
};

const ENTITY_KIND_NOUN: Record<EntityKind, string> = {
  area: "areas",
  project: "projects",
  building: "buildings",
};

export function Controls({
  selectionNames = new Map(),
}: {
  /** Real names for whatever's currently in `map.selectedIds`, so the picker's
   * chips read as "Dubai Marina" rather than "#292". Resolved by MapView from
   * whichever `/geo/*` payload matches the current granularity — that payload
   * is already scoped to exactly these ids once `filterMode === "selected"`
   * (styling.ts's `selectedIdsParam`), so no extra request is needed here. */
  selectionNames?: Map<number, string>;
}) {
  const map = useStore((s) => s.state.map);
  const dispatch = useStore((s) => s.dispatch);
  const { data: usages } = useUsages();
  const [open, toggleOpen] = useCollapse();

  const kind = granularityToEntityKind(map.granularity);

  return (
    <div className="map-controls panel">
      <div className="map-controls-head">
        <span className="panel-title">Map</span>
        <span className="spacer" />
        <div className="row" role="group" aria-label="Filter mode">
          {MAP_FILTER_MODES.map((mode) => (
            <button
              key={mode}
              type="button"
              className="btn sm"
              aria-pressed={map.filterMode === mode}
              onClick={() => dispatch({ type: "map/set", patch: { filterMode: mode } })}
            >
              {FILTER_MODE_LABEL[mode]}
            </button>
          ))}
        </div>
        <CollapseToggle open={open} onClick={toggleOpen} label="filters" />
      </div>
      {!open ? null : (
      <>
      <div className="map-controls-grid">
        <Field label="Semantics">
          <select
            aria-label="Semantics"
            value={map.semantics}
            onChange={(e) =>
              dispatch({ type: "map/set", patch: { semantics: e.target.value as MapSemantics } })
            }
          >
            {MAP_SEMANTICS.map((s) => (
              <option key={s} value={s}>
                {SEMANTICS_LABEL[s]}
              </option>
            ))}
          </select>
        </Field>

        <Field label="Granularity">
          <select
            aria-label="Granularity"
            value={map.granularity}
            onChange={(e) => {
              const granularity = e.target.value as MapGranularity;
              dispatch({
                type: "map/set",
                // A selection built while browsing one kind is meaningless
                // under another (a project id sent as area_ids matches
                // nothing) — clear it on switch rather than silently drop
                // the request's scoping the moment the granularity changes.
                patch: { granularity, selectedIds: [] },
              });
            }}
          >
            {MAP_GRANULARITIES.map((g) => (
              <option key={g} value={g}>
                {GRANULARITY_LABEL[g]}
              </option>
            ))}
          </select>
        </Field>

        <Field label="Encoding" help={map.encoding === "height" ? "Dots without a boundary are sized, not extruded" : undefined}>
          <div className="row" role="group" aria-label="Encoding">
            {MAP_ENCODINGS.map((enc) => (
              <button
                key={enc}
                type="button"
                className="btn sm"
                aria-pressed={map.encoding === enc}
                onClick={() => {
                  if (enc === map.encoding) return;
                  // A 3D encoding is invisible from directly overhead — bump
                  // the pitch when switching in, but never fight a pitch the
                  // user already set (or reset it going back to flat colour;
                  // that's the user's camera to keep).
                  const viewport =
                    enc === "height" && map.viewport.pitch === 0
                      ? { ...map.viewport, pitch: 55 }
                      : map.viewport;
                  dispatch({ type: "map/set", patch: { encoding: enc, viewport } });
                }}
              >
                {ENCODING_LABEL[enc]}
              </button>
            ))}
          </div>
        </Field>

        <Field label="Usage">
          <select
            aria-label="Usage"
            value={map.usage ?? ""}
            onChange={(e) =>
              dispatch({ type: "map/set", patch: { usage: e.target.value || null } })
            }
          >
            <option value="">All usages</option>
            {(usages ?? []).map((u) => (
              <option key={u.usage} value={u.usage}>
                {u.usage}
              </option>
            ))}
          </select>
        </Field>

        <DateField
          label="From"
          value={map.monthFrom}
          onChange={(monthFrom) => dispatch({ type: "map/set", patch: { monthFrom } })}
        />
        <DateField
          label="To"
          value={map.monthTo}
          onChange={(monthTo) => dispatch({ type: "map/set", patch: { monthTo } })}
        />

        <Field label="Min sample" help="Areas below this sale count are excluded server-side">
          <input
            aria-label="Min sample"
            type="number"
            min={0}
            value={map.minSample ?? ""}
            placeholder="default"
            onChange={(e) => {
              const v = e.target.value;
              dispatch({
                type: "map/set",
                patch: { minSample: v === "" ? null : Math.max(0, Number(v)) },
              });
            }}
          />
        </Field>
      </div>

      {map.filterMode === "selected" ? (
        <div className="map-controls-selection">
          <Field
            label={`Selected ${ENTITY_KIND_NOUN[kind]}`}
            help={
              map.selectedIds.length === 0
                ? `Search and pick which ${ENTITY_KIND_NOUN[kind]} to show — nothing picked yet shows nothing on the map.`
                : undefined
            }
          >
            <EntityPicker
              kind={kind}
              entityIds={map.selectedIds}
              names={selectionNames}
              onAdd={(id) => {
                // Silently capped rather than surfaced as an error: the same
                // ceiling the API enforces (config.py's max_entity_ids) and
                // hitting it exactly means "you've already picked as many as
                // a single request can carry," not a mistake to correct.
                if (map.selectedIds.includes(id) || map.selectedIds.length >= MAX_SELECTED_IDS) return;
                dispatch({ type: "map/set", patch: { selectedIds: [...map.selectedIds, id] } });
              }}
              onRemove={(id) =>
                dispatch({
                  type: "map/set",
                  patch: { selectedIds: map.selectedIds.filter((x) => x !== id) },
                })
              }
            />
          </Field>
        </div>
      ) : null}
      </>
      )}
    </div>
  );
}
