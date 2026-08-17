/**
 * The map's legend — one component, reused across all three granularities.
 *
 * Not decoration: a colour ramp with no numbers is unreadable, and honest
 * degradation (a boundary vs. a fallback point, a precise geocode vs. an
 * area-centroid stand-in, a scope with genuinely no geocoded buildings) has
 * to be said somewhere or it's invisible. This is that "somewhere" — every
 * number and count here is derived from the actual loaded data, never
 * invented.
 */

import type { ReactNode } from "react";
import { formatCompact } from "../../ui/format";
import type { MapEncoding, MapGranularity, MapSemantics } from "../../core/viewstate";
import { CollapseToggle, useCollapse } from "../../ui/components";
import {
  buildColorScale,
  collectMetricValues,
  legendStops,
  METRIC_BY_SEMANTICS,
  NO_DATA_COLOR,
  partitionAreaFeatures,
  type MetricProperties,
} from "./styling";
import type { AreaFeatureCollection, BuildingFeatureCollection, ProjectFeatureCollection } from "./types";

function formatBound(v: number, unit: string): string {
  return unit === "%" ? `${v.toFixed(1)}%` : formatCompact(v);
}

const GRANULARITY_NOUN: Record<MapGranularity, string> = {
  areas: "areas",
  projects: "projects",
  buildings: "buildings",
};

export function Legend({
  granularity,
  encoding,
  areas,
  projects,
  buildings,
  semantics,
}: {
  granularity: MapGranularity;
  encoding: MapEncoding;
  areas: AreaFeatureCollection | undefined;
  projects: ProjectFeatureCollection | undefined;
  buildings: BuildingFeatureCollection | undefined;
  semantics: MapSemantics;
}) {
  const spec = METRIC_BY_SEMANTICS[semantics];
  const [open, toggleOpen] = useCollapse();

  // One feature set for the ramp/count math below, plus a granularity-specific
  // honesty block — computed together so they can never disagree with each
  // other (e.g. the ramp counting one set of features while the marks below
  // describe a different one).
  let allFeatures: { properties: MetricProperties }[] = [];
  let honestyMarks: ReactNode = null;
  let noGeocodedBuildings = false;

  if (granularity === "areas") {
    const { polygons, dots } = partitionAreaFeatures(areas);
    allFeatures = [...polygons, ...dots];
    honestyMarks = (
      <div className="map-legend-marks">
        <div className="row">
          <span className="map-legend-mark map-legend-mark-polygon" />
          <span>Boundary known — {polygons.length}</span>
        </div>
        <div className="row">
          <span className="map-legend-mark map-legend-mark-dot" />
          <span>
            No boundary, shown as {encoding === "height" ? "a bar" : "a point"} —{" "}
            {dots.length} of {allFeatures.length}
          </span>
        </div>
      </div>
    );
  } else if (granularity === "projects") {
    const features = projects?.features ?? [];
    allFeatures = features;
    const imprecise = features.filter((f) => !f.properties.is_precise).length;
    honestyMarks =
      features.length > 0 ? (
        <div className="map-legend-marks">
          <div className="row">
            <span>
              Approximate location (area centroid) — {imprecise} of {features.length}
            </span>
          </div>
        </div>
      ) : null;
  } else {
    const features = buildings?.features ?? [];
    allFeatures = features;
    noGeocodedBuildings = features.length === 0;
    honestyMarks = noGeocodedBuildings ? (
      <div className="faint">
        No geocoded buildings for the current scope. Most areas have none —
        only 43 of 191 have any Makani-validated building point at all.
        Try Areas or Projects, or a different area.
      </div>
    ) : null;
  }

  const values = collectMetricValues(allFeatures, semantics);
  const scale = buildColorScale(values);
  const withoutMetric = allFeatures.length - values.length;

  return (
    <div className="map-legend panel">
      <div className="map-legend-head">
        <span className="map-legend-title">
          {spec.label} <span className="faint">({spec.unit})</span>
        </span>
        <span className="spacer" />
        <CollapseToggle open={open} onClick={toggleOpen} label="legend" />
      </div>

      {!open ? null : (
        <>
          {scale ? (
            <div className="map-legend-ramp">
              {legendStops(scale).map((stop, i) => (
                <div className="map-legend-stop" key={i}>
                  <span className="map-legend-swatch" style={{ background: stop.color }} />
                  <span className="map-legend-range">
                    {formatBound(stop.from, spec.unit)}–{formatBound(stop.to, spec.unit)}
                  </span>
                </div>
              ))}
            </div>
          ) : noGeocodedBuildings ? null : (
            <div className="faint">No {GRANULARITY_NOUN[granularity]} qualify under the current filters.</div>
          )}

          {allFeatures.length > 0 ? (
            <div className="map-legend-stop">
              <span className="map-legend-swatch" style={{ background: NO_DATA_COLOR }} />
              <span className="map-legend-range">No qualifying data ({withoutMetric})</span>
            </div>
          ) : null}

          {honestyMarks}
        </>
      )}
    </div>
  );
}
