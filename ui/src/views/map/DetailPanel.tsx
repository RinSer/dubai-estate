/**
 * What is known about the picked area, project or building, and where to go
 * from there: its history, and the records behind the figures.
 *
 * Reads the feature from the payload the map already loaded, so opening it
 * makes no request. Exactly one of `map.selected{Area,Project,Building}Id` is
 * ever set (MapView's `selectOnly`).
 */

import type { ReactNode } from "react";
import type { MapSemantics } from "../../core/viewstate";
import { Note, Panel, SampleSize } from "../../ui/components";
import { displayName } from "../../ui/displayName";
import { formatMoney, formatMonth, formatPct } from "../../ui/format";
import { METRIC_BY_SEMANTICS, metricValue, sampleCount, type MetricProperties } from "./styling";
import type { AreaFeatureCollection, BuildingFeatureCollection, ProjectFeatureCollection } from "./types";

export type MapSelection =
  | { kind: "area"; id: number }
  | { kind: "project"; id: number }
  | { kind: "building"; id: number };

export type OpenTarget = "history" | "sales" | "rents";

const NOUN: Record<MapSemantics, string> = { sales: "sales", rents: "leases", yield: "sales" };

function formatValue(props: MetricProperties, semantics: MapSemantics): string {
  const value = metricValue(props, semantics);
  return semantics === "yield" ? formatPct(value) : formatMoney(value);
}

/** The measure on the map now, large, with how much stands behind it. */
function Headline({ props, semantics, when }: { props: MetricProperties; semantics: MapSemantics; when: string | null }) {
  const spec = METRIC_BY_SEMANTICS[semantics];
  if (when === null || metricValue(props, semantics) === null) {
    return <p className="muted">No records match the current filters. Try a longer period or another property type.</p>;
  }
  return (
    <div>
      <span className="muted">{spec.label}</span>
      <div className="map-detail-value">
        {formatValue(props, semantics)}
        {spec.unit === "%" ? null : <span className="map-detail-unit">{spec.unit}</span>}
      </div>
      <div className="row map-detail-basis">
        <SampleSize n={sampleCount(props, semantics)} noun={NOUN[semantics]} />
        <span className="faint">{when}</span>
      </div>
    </div>
  );
}

/** The two measures the map is not showing. */
function OtherMeasures({ props, semantics }: { props: MetricProperties; semantics: MapSemantics }) {
  const others = (["sales", "rents", "yield"] as const).filter(
    (s) => s !== semantics && metricValue(props, s) !== null,
  );
  if (others.length === 0) return null;
  return (
    <dl className="map-detail-others">
      {others.map((s) => (
        <div key={s}>
          <dt>{METRIC_BY_SEMANTICS[s].label}</dt>
          <dd>
            {formatValue(props, s)} {s === "yield" ? null : <span className="faint">{METRIC_BY_SEMANTICS[s].unit}</span>}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function Frame({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <Panel
      title={title}
      actions={
        <button type="button" className="btn subtle sm" onClick={onClose}>
          Close
        </button>
      }
    >
      <div className="stack">{children}</div>
    </Panel>
  );
}

function Actions({ targets, onOpen }: { targets: OpenTarget[]; onOpen: (target: OpenTarget) => void }) {
  const label: Record<OpenTarget, string> = { history: "See its history", sales: "See the sales", rents: "See the leases" };
  return (
    <div className="map-detail-actions">
      {targets.map((t, i) => (
        <button key={t} type="button" className={`btn${i === 0 ? " primary" : ""}`} onClick={() => onOpen(t)}>
          {label[t]}
        </button>
      ))}
    </div>
  );
}

export function DetailPanel({
  selection,
  areas,
  projects,
  buildings,
  semantics,
  onClose,
  onOpen,
}: {
  selection: MapSelection;
  areas: AreaFeatureCollection | undefined;
  projects: ProjectFeatureCollection | undefined;
  buildings: BuildingFeatureCollection | undefined;
  semantics: MapSemantics;
  onClose: () => void;
  onOpen: (target: OpenTarget) => void;
}) {
  // The picked place came from this same payload, so it is only ever missing
  // for a moment, while the data reloads.
  const loading = (
    <Frame title="Loading…" onClose={onClose}>
      <span className="faint">Fetching this place's figures.</span>
    </Frame>
  );

  if (selection.kind === "area") {
    const p = areas?.features.find((f) => f.properties.area_id === selection.id)?.properties;
    if (!p) return loading;
    return (
      <Frame title={displayName(p.name_en)} onClose={onClose}>
        <Headline props={p} semantics={semantics} when={p.metric_month ? `in ${formatMonth(p.metric_month)}` : null} />
        <OtherMeasures props={p} semantics={semantics} />
        <Actions targets={["history", "sales", "rents"]} onOpen={onOpen} />
        {p.dld_area_code ? <span className="faint">Land department code {p.dld_area_code}</span> : null}
      </Frame>
    );
  }

  if (selection.kind === "project") {
    const p = projects?.features.find((f) => f.properties.project_id === selection.id)?.properties;
    if (!p) return loading;
    return (
      <Frame title={displayName(p.name_en)} onClose={onClose}>
        <Headline props={p} semantics={semantics} when={p.metric_month ? `in ${formatMonth(p.metric_month)}` : null} />
        <OtherMeasures props={p} semantics={semantics} />
        {!p.is_precise ? (
          <Note tone="warn">
            Approximate location. This project has no exact position, so it stands at the centre of its area.
          </Note>
        ) : null}
        <Actions targets={["history", "sales", "rents"]} onOpen={onOpen} />
        {p.status || p.geo_building_count ? (
          <span className="faint">
            {[p.status && `Status: ${displayName(p.status).toLowerCase()}`, p.geo_building_count && `${p.geo_building_count} buildings on the map`]
              .filter(Boolean)
              .join(". ")}
          </span>
        ) : null}
      </Frame>
    );
  }

  const p = buildings?.features.find((f) => f.properties.building_id === selection.id)?.properties;
  if (!p) return loading;
  return (
    <Frame title={displayName(p.name_en)} onClose={onClose}>
      {semantics === "sales" ? (
        <Headline props={p} semantics={semantics} when={p.sale_cnt != null ? "in the last 12 months" : null} />
      ) : (
        <p className="muted">
          Rents and yields are not available for single buildings: a registered lease names the project, never the
          building. Switch to Price, or look at the project.
        </p>
      )}
      <Actions targets={["sales"]} onOpen={onOpen} />
      {p.floors ? <span className="faint">{p.floors} floors</span> : null}
    </Frame>
  );
}
