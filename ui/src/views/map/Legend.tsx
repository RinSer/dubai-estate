/**
 * The colour scale, and what the map cannot show exactly.
 *
 * A ramp without numbers is unreadable, and a place without a known outline or
 * an exact position must be said to be so. Every number here is counted from
 * the loaded data.
 */

import type { ReactNode } from "react";
import type { MapEncoding, MapGranularity, MapSemantics } from "../../core/viewstate";
import { formatCompact } from "../../ui/format";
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

  // One feature set for the scale and the counts, so they can never disagree.
  let features: { properties: MetricProperties }[];
  let exactness: ReactNode = null;
  const loaded = { areas, projects, buildings }[granularity] !== undefined;

  if (granularity === "areas") {
    const { polygons, dots } = partitionAreaFeatures(areas);
    features = [...polygons, ...dots];
    if (dots.length > 0) {
      exactness = (
        <p>
          {dots.length} of {features.length} areas have no published outline, so each is{" "}
          {encoding === "height" ? "a square bar" : "a dot"} at its centre.
        </p>
      );
    }
  } else if (granularity === "projects") {
    const all = projects?.features ?? [];
    features = all;
    const approximate = all.filter((f) => !f.properties.is_precise).length;
    if (approximate > 0) {
      exactness = (
        <p>
          {approximate} of {all.length} projects have no exact position and stand at the centre of their area.
        </p>
      );
    }
  } else {
    features = buildings?.features ?? [];
  }

  const values = collectMetricValues(features, semantics);
  const scale = buildColorScale(values);
  const stops = scale ? legendStops(scale) : [];
  const without = features.length - values.length;

  return (
    <div className="map-legend">
      {stops.length > 0 ? (
        <figure className="map-scale" aria-label={`Colour scale, ${spec.unit}`}>
          <div className="map-scale-ramp">
            {stops.map((stop) => (
              <span key={stop.color} style={{ background: stop.color }} />
            ))}
          </div>
          <div className="map-scale-numbers">
            {stops.map((stop) => (
              <span key={stop.color}>{formatBound(stop.from, spec.unit)}</span>
            ))}
            <span>{formatBound(stops[stops.length - 1].to, spec.unit)}</span>
          </div>
          <figcaption>
            {spec.unit === "%" ? `${spec.label} a year` : spec.unit}. Darker is higher.
          </figcaption>
        </figure>
      ) : !loaded ? null : granularity === "buildings" && features.length === 0 ? (
        <p>No buildings are placed on the map here yet. Pick another area, or show projects instead.</p>
      ) : (
        <p>Nothing matches these filters. Try a longer period or another property type.</p>
      )}

      {without > 0 && stops.length > 0 ? (
        <p>
          <span className="map-legend-grey" style={{ background: NO_DATA_COLOR }} />
          Grey: no records for these filters ({without})
        </p>
      ) : null}

      {exactness}
    </div>
  );
}
