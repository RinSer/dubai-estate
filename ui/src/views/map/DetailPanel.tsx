/**
 * Detail panel for whichever entity is currently selected — an area, a
 * project, or a building. Exactly one of `map.selected{Area,Project,
 * Building}Id` is ever non-null (MapView's `selectOnly`), so this always has
 * a single, unambiguous thing to show.
 *
 * Looks the feature up in whatever `/geo/*` payload is already loaded rather
 * than firing a second request — the map already has everything this needs
 * (name, code, latest metrics) as feature properties.
 */

import { Badge, Note, Panel, SampleSize } from "../../ui/components";
import { formatCompact, formatMoney, formatPct } from "../../ui/format";
import { metricValue, sampleCount, METRIC_BY_SEMANTICS, type MetricProperties } from "./styling";
import type { AreaFeatureCollection, BuildingFeatureCollection, ProjectFeatureCollection } from "./types";
import type { MapSemantics } from "../../core/viewstate";

export type MapSelection =
  | { kind: "area"; id: number }
  | { kind: "project"; id: number }
  | { kind: "building"; id: number };

/** The headline metric for the current semantics, plus its sample size and
 * "as of" line — the one block every entity kind shows the same way. */
function HeadlineMetric({
  props,
  semantics,
  asOf,
}: {
  props: MetricProperties;
  semantics: MapSemantics;
  asOf: string | null;
}) {
  const spec = METRIC_BY_SEMANTICS[semantics];
  const value = metricValue(props, semantics);
  const n = sampleCount(props, semantics);
  return (
    <div className="map-detail-metrics">
      <div className="map-detail-metric">
        <span className="map-field-label">{spec.label}</span>
        <span className="map-detail-value">
          {value === null ? "–" : spec.unit === "%" ? formatPct(value) : formatCompact(value)}
          <span className="faint"> {spec.unit}</span>
        </span>
        <SampleSize n={n} />
      </div>
      {asOf ? (
        <div className="faint">
          As of {asOf}
          {props.usage ? ` · ${props.usage}` : ""}
        </div>
      ) : (
        <div className="faint">No qualifying mart data for the current filters.</div>
      )}
    </div>
  );
}

/** Sale/rent/yield side-by-side — only meaningful where all three CAN exist
 * (areas and projects). Buildings never call this; see `BuildingDetail`. */
function AllThreeMetrics({ props }: { props: MetricProperties }) {
  return (
    <div className="map-detail-all-metrics">
      <div>
        <span className="map-field-label">Sale</span>
        <span>{formatMoney(props.sale_median_price_m2)} AED/m²</span>
        <SampleSize n={sampleCount(props, "sales")} />
      </div>
      <div>
        <span className="map-field-label">Rent</span>
        <span>{formatMoney(props.rent_median_annual_m2)} AED/m²/yr</span>
        <SampleSize n={sampleCount(props, "rents")} />
      </div>
      <div>
        <span className="map-field-label">Yield</span>
        <span>{formatPct(props.gross_yield_pct)}</span>
      </div>
    </div>
  );
}

function NotFound({ onClose }: { onClose: () => void }) {
  return (
    <Panel
      title="Loading…"
      actions={
        <button className="btn subtle sm" onClick={onClose}>
          Close
        </button>
      }
    >
      {/* The clicked feature came from a source built from this same payload,
          so this only happens mid-refetch — not worth a full ErrorNote for a
          state that resolves itself a moment later. */}
      <span className="faint">Loading…</span>
    </Panel>
  );
}

function AreaDetail({
  data,
  areaId,
  semantics,
  onClose,
}: {
  data: AreaFeatureCollection | undefined;
  areaId: number;
  semantics: MapSemantics;
  onClose: () => void;
}) {
  const feature = data?.features.find((f) => f.properties.area_id === areaId);
  if (!feature) return <NotFound onClose={onClose} />;
  const p = feature.properties;

  return (
    <Panel
      title={p.name_en}
      actions={
        <button className="btn subtle sm" onClick={onClose}>
          Close
        </button>
      }
    >
      <div className="stack">
        <div className="row" style={{ flexWrap: "wrap" }}>
          {p.dld_area_code ? <Badge>{p.dld_area_code}</Badge> : null}
          <Badge tone={p.has_boundary ? "ok" : "warn"}>
            {p.has_boundary ? "boundary" : "point only"}
          </Badge>
          {p.zone_name ? <Badge>{p.zone_name}</Badge> : null}
        </div>
        <HeadlineMetric props={p} semantics={semantics} asOf={p.metric_month ?? null} />
        {p.metric_month ? <AllThreeMetrics props={p} /> : null}
      </div>
    </Panel>
  );
}

function ProjectDetail({
  data,
  projectId,
  semantics,
  onClose,
}: {
  data: ProjectFeatureCollection | undefined;
  projectId: number;
  semantics: MapSemantics;
  onClose: () => void;
}) {
  const feature = data?.features.find((f) => f.properties.project_id === projectId);
  if (!feature) return <NotFound onClose={onClose} />;
  const p = feature.properties;

  return (
    <Panel
      title={p.name_en}
      actions={
        <button className="btn subtle sm" onClick={onClose}>
          Close
        </button>
      }
    >
      <div className="stack">
        <div className="row" style={{ flexWrap: "wrap" }}>
          {p.status ? <Badge>{p.status}</Badge> : null}
          {p.geo_building_count ? <Badge>{p.geo_building_count} buildings</Badge> : null}
        </div>
        {!p.is_precise ? (
          <Note tone="warn">
            Approximate location — this project has no precise geocode, so it's
            positioned at its area's centroid. The 3D bar's footprint is
            illustrative, not the project's real outline.
          </Note>
        ) : null}
        <HeadlineMetric props={p} semantics={semantics} asOf={p.metric_month ?? null} />
        {p.metric_month ? <AllThreeMetrics props={p} /> : null}
      </div>
    </Panel>
  );
}

function BuildingDetail({
  data,
  buildingId,
  semantics,
  onClose,
}: {
  data: BuildingFeatureCollection | undefined;
  buildingId: number;
  semantics: MapSemantics;
  onClose: () => void;
}) {
  const feature = data?.features.find((f) => f.properties.building_id === buildingId);
  if (!feature) return <NotFound onClose={onClose} />;
  const p = feature.properties;
  // Sales-only, permanently — see BuildingProperties's doc comment. Asking
  // for rents/yield here must read as "not available at this grain," never
  // as "no data yet" (which is what an empty HeadlineMetric would otherwise
  // imply), so that case gets its own message instead of reusing the metric
  // block.
  const salesOnly = semantics === "sales";

  return (
    <Panel
      title={p.name_en}
      actions={
        <button className="btn subtle sm" onClick={onClose}>
          Close
        </button>
      }
    >
      <div className="stack">
        <div className="row" style={{ flexWrap: "wrap" }}>
          {p.floors ? <Badge>{p.floors} floors</Badge> : null}
          {p.rooms ? <Badge>{p.rooms} rooms</Badge> : null}
          {p.sample_tier ? <Badge tone={p.sample_tier === "strong" ? "ok" : "neutral"}>{p.sample_tier} sample</Badge> : null}
        </div>
        {salesOnly ? (
          <HeadlineMetric props={p} semantics={semantics} asOf={p.sale_cnt != null ? "trailing 12 months" : null} />
        ) : (
          <div className="faint">
            No rent or yield figures exist at building level — no rent contract
            carries a building id, so this can never be computed, not just
            missing for now.
          </div>
        )}
      </div>
    </Panel>
  );
}

export function DetailPanel({
  selection,
  areas,
  projects,
  buildings,
  semantics,
  onClose,
}: {
  selection: MapSelection;
  areas: AreaFeatureCollection | undefined;
  projects: ProjectFeatureCollection | undefined;
  buildings: BuildingFeatureCollection | undefined;
  semantics: MapSemantics;
  onClose: () => void;
}) {
  if (selection.kind === "area") {
    return <AreaDetail data={areas} areaId={selection.id} semantics={semantics} onClose={onClose} />;
  }
  if (selection.kind === "project") {
    return (
      <ProjectDetail data={projects} projectId={selection.id} semantics={semantics} onClose={onClose} />
    );
  }
  return (
    <BuildingDetail data={buildings} buildingId={selection.id} semantics={semantics} onClose={onClose} />
  );
}
