/**
 * The map's one panel. Top to bottom it answers, in order: what am I looking
 * at, what do the colours mean, where is my place, and how do I change it.
 *
 * What people use most (the measure, finding a place, what to show) is always
 * in sight. Dates and the sample threshold sit behind "more filters", which
 * open beside the panel so it never outgrows the window. On a phone everything
 * below the scale folds away instead. The whole panel can be hidden too.
 */

import { useState, type ReactNode } from "react";
import { useUsages } from "../../core/queries";
import { useStore } from "../../core/store";
import {
  MAX_SELECTED_IDS,
  type MapEncoding,
  type MapGranularity,
  type MapSemantics,
} from "../../core/viewstate";
import { CollapseToggle, DateField, Field, Segments, useCollapse, UsageField } from "../../ui/components";
import { EntityPicker } from "../../ui/EntityPicker";
import { granularityToEntityKind } from "./styling";

const MEASURES: { value: MapSemantics; label: string }[] = [
  { value: "sales", label: "Price" },
  { value: "rents", label: "Rent" },
  { value: "yield", label: "Yield" },
];

const PLACES: { value: MapGranularity; label: string }[] = [
  { value: "areas", label: "Areas" },
  { value: "projects", label: "Projects" },
  { value: "buildings", label: "Buildings" },
];

const SHAPES: { value: MapEncoding; label: string }[] = [
  { value: "height", label: "3D" },
  { value: "color", label: "Flat" },
];

const ONE_PLACE: Record<MapGranularity, string> = {
  areas: "area",
  projects: "project",
  buildings: "building",
};

function headline(semantics: MapSemantics, usage: string | null): string {
  const what = usage === "Residential" ? "homes" : "properties";
  if (semantics === "sales") return `What ${what} sell for`;
  if (semantics === "rents") return `What ${what} rent for`;
  return "What a year's rent returns";
}

const SUBLINE: Record<MapSemantics, string> = {
  sales: "Middle price per m²",
  rents: "Middle rent per m², for a year",
  yield: "A year's rent as a share of the price, before costs",
};

const isPhone = () => window.matchMedia("(max-width: 720px)").matches;

export function Controls({
  selectionNames = new Map(),
  legend,
}: {
  /** Names for `map.selectedIds`, resolved by MapView from the payload already loaded. */
  selectionNames?: Map<number, string>;
  /** The colour scale, shown right under the measure that sets it. */
  legend?: ReactNode;
}) {
  const map = useStore((s) => s.state.map);
  const dispatch = useStore((s) => s.dispatch);
  const { data: usages } = useUsages();
  const [open, setOpen] = useState(() => !isPhone());
  const [moreOpen, toggleMore] = useCollapse(false);
  const [shown, toggleShown] = useCollapse(true);

  const kind = granularityToEntityKind(map.granularity);

  // One button that stays in place, so keyboard focus survives the switch.
  const visibility = (
    <button type="button" className="btn sm map-panel-visibility" aria-expanded={shown} onClick={toggleShown}>
      {shown ? "Hide" : "Show filters"}
    </button>
  );
  if (!shown) {
    return (
      <section className="map-panel-hidden" aria-label="Map settings">
        {visibility}
      </section>
    );
  }

  return (
    <section className="map-panel panel" aria-label="Map settings">
      {visibility}
      <div className="map-panel-head">
        <h1>{headline(map.semantics, map.usage)}</h1>
        <p className="muted">
          {SUBLINE[map.semantics]}, by {ONE_PLACE[map.granularity]}
        </p>
      </div>

      <Segments
        label="Measure"
        value={map.semantics}
        options={MEASURES}
        onChange={(semantics) => dispatch({ type: "map/set", patch: { semantics } })}
      />

      {legend}

      <button
        type="button"
        className="btn sm map-panel-phone-toggle"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {open ? "Back to the map" : "Find a place or filter"}
      </button>

      {open ? (
        <div className="map-panel-more">
          <EntityPicker
            kind={kind}
            entityIds={map.selectedIds}
            names={selectionNames}
            onAdd={(id) => {
              // The API takes at most this many ids in one request.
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

          <div className="map-panel-switches">
            <Segments
              label="Show"
              value={map.granularity}
              options={PLACES}
              // Ids picked for one kind of place mean nothing for another.
              onChange={(granularity) => dispatch({ type: "map/set", patch: { granularity, selectedIds: [] } })}
            />
            <Segments
              label="Shape"
              value={map.encoding}
              options={SHAPES}
              onChange={(encoding) => {
                // Height cannot be seen from straight above. Tilt the camera then,
                // but never fight a tilt the user already set.
                const viewport =
                  encoding === "height" && map.viewport.pitch === 0
                    ? { ...map.viewport, pitch: 55 }
                    : map.viewport;
                dispatch({ type: "map/set", patch: { encoding, viewport } });
              }}
            />
          </div>

          <UsageField
            value={map.usage}
            usages={usages}
            onChange={(usage) => dispatch({ type: "map/set", patch: { usage } })}
          />

          <div>
            <CollapseToggle open={moreOpen} onClick={toggleMore} label="more filters" />
          </div>
          {moreOpen ? (
            <div className="map-panel-filters">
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
              <Field label="Fewest records" help="Leave out figures based on fewer sales or leases than this.">
                <input
                  type="number"
                  min={0}
                  value={map.minSample ?? ""}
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
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
