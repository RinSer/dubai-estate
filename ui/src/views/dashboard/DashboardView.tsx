/**
 * The dashboard view: pick entities, compare a metric over time.
 *
 * Split into DashboardView (always mounted) and DashboardBody (mounted only
 * once an entity is selected) so that the expensive hooks — the mart series
 * fetch and the metrics-meta fetch — simply don't exist until there's
 * something to fetch. An idle, nothing-picked dashboard fires zero requests
 * beyond the entity picker's own (itself gated on focus, see EntityPicker).
 */

import { useEffect, useMemo, useState } from "react";
import { type ApiError, apiGet } from "../../core/client";
import { type Page, useMetricsMeta } from "../../core/queries";
import type { Action } from "../../core/reducer";
import { useStore } from "../../core/store";
import type { DashboardState } from "../../core/viewstate";
import { Caveats, ErrorNote, Segments, Spinner } from "../../ui/components";
import { displayName } from "../../ui/displayName";
import { assignEntityColors, MAX_COLORS } from "../../ui/entityColor";
import { Controls } from "./Controls";
import "./dashboard.css";
import { EntityPicker } from "../../ui/EntityPicker";
import { SummaryStrip } from "./SummaryStrip";
import { TimeSeriesChart } from "./TimeSeriesChart";
import { buildDashboardSeries } from "./transforms";
import { useDashboardMart, useEntityNameFallback } from "./useDashboardMart";

/** Comparisons worth seeing first, by registered name: ids belong to the database. */
const STARTERS: { label: string; names: string[] }[] = [
  { label: "Dubai Marina and Palm Jumeirah", names: ["DUBAI MARINA", "PALM JUMEIRAH"] },
  { label: "Business Bay and Jumeirah Village Circle", names: ["BUSINESS BAY", "JUMEIRAH VILLAGE CIRCLE"] },
  { label: "Dubai Hills and Arabian Ranches", names: ["DUBAI HILLS", "ARABIAN RANCHES I"] },
];

async function findAreas(names: string[]): Promise<{ id: number; name_en: string }[]> {
  const pages = await Promise.all(
    names.map((q) => apiGet<Page<{ id: number; name_en: string }>>("/dimensions/areas", { q, limit: 20 })),
  );
  return pages.flatMap((page, i) => page.items.filter((a) => a.name_en === names[i]).slice(0, 1));
}

function Starters({ onPick }: { onPick: (areas: { id: number; name_en: string }[]) => void }) {
  const [error, setError] = useState<unknown>(null);
  return (
    <div className="empty-state">
      <strong>Pick an area or project to see its history</strong>
      <span className="muted">Add a second one to compare them on the same chart. Or start with one of these:</span>
      <div className="chips" style={{ marginTop: 8 }}>
        {STARTERS.map((s) => (
          <button
            key={s.label}
            type="button"
            className="btn"
            onClick={() => {
              setError(null);
              findAreas(s.names)
                .then((found) => {
                  if (found.length === 0) throw new Error("Those areas could not be found. Search for one above.");
                  onPick(found);
                })
                .catch(setError);
            }}
          >
            {s.label}
          </button>
        ))}
      </div>
      {error ? <ErrorNote error={error} /> : null}
    </div>
  );
}

function DashboardBody({
  dashboard,
  dispatch,
  names,
  onNames,
}: {
  dashboard: DashboardState;
  dispatch: (action: Action) => void;
  names: Map<number, string>;
  /** Reports every name resolved here, for the chips above. */
  onNames: (names: Map<number, string>) => void;
}) {
  const mart = useDashboardMart(dashboard);
  const metricsMeta = useMetricsMeta();

  // Fold in names the mart response already carries (every MartRow has one)
  // before asking the fallback hook to resolve anything — otherwise an id
  // picked from a URL restore, rather than through the picker, would fetch
  // its name a second time even though the mart call just supplied it.
  const knownNames = useMemo(() => {
    const m = new Map(names);
    for (const row of mart.data?.items ?? []) {
      if (!m.has(row.entity_id)) m.set(row.entity_id, row.name_en);
    }
    return m;
  }, [names, mart.data]);

  const fallback = useEntityNameFallback(dashboard.entityType, dashboard.entityIds, knownNames);
  const allNames = useMemo(() => {
    const m = new Map(knownNames);
    for (const [id, name] of fallback.data ?? []) m.set(id, name);
    return m;
  }, [knownNames, fallback.data]);
  useEffect(() => onNames(allNames), [allNames, onNames]);

  const series = useMemo(
    () =>
      buildDashboardSeries(
        mart.data?.items ?? [],
        dashboard.entityIds,
        allNames,
        dashboard.metric,
        dashboard.transform,
      ),
    [mart.data, dashboard.entityIds, allNames, dashboard.metric, dashboard.transform],
  );

  const meta = metricsMeta.data as { methodology?: string; caveats?: string[] } | undefined;

  // An old, DLD-superseded area code among the picked ids 422s the whole
  // batched request. The server names exactly which id and which current
  // areas replace it (CLAUDE.md, AREA_CODE_MIGRATION_ANALYSIS.md); swap that
  // one id for the chosen candidate rather than making the user start over.
  function onPickArea(candidateId: number) {
    const oldId = Number((mart.error as ApiError | undefined)?.body?.old_area_id);
    const nextIds = dashboard.entityIds.map((id) => (id === oldId ? candidateId : id));
    dispatch({ type: "dashboard/set", patch: { entityIds: nextIds } });
  }

  return (
    <>
      <Controls state={dashboard} dispatch={dispatch} />

      <div className="stack" aria-busy={mart.isFetching}>
        {mart.error ? (
          <ErrorNote error={mart.error} onPickArea={onPickArea} />
        ) : mart.isLoading ? (
          <Spinner label="Loading the figures…" />
        ) : (
          <TimeSeriesChart series={series} metric={dashboard.metric} transform={dashboard.transform} />
        )}
        {mart.data?.missing_ids?.length ? (
          <span className="muted">
            No records for {mart.data.missing_ids.map((id) => displayName(allNames.get(id)) || `#${id}`).join(", ")}.
          </span>
        ) : null}
      </div>

      {mart.data ? (
        <section className="stack">
          <h2>Latest month on record</h2>
          <SummaryStrip series={series} metric={dashboard.metric} />
        </section>
      ) : null}
      <Caveats caveats={meta?.caveats} methodology={meta?.methodology} />
    </>
  );
}

export function DashboardView() {
  const dashboard = useStore((s) => s.state.dashboard);
  const dispatch = useStore((s) => s.dispatch);
  const [manualNames, setManualNames] = useState<Map<number, string>>(new Map());
  /** Names the figures came with: a link or the map's "See its history" picks by id alone. */
  const [resolvedNames, setResolvedNames] = useState<Map<number, string>>(new Map());
  const names = useMemo(() => new Map([...manualNames, ...resolvedNames]), [manualNames, resolvedNames]);

  function addEntity(id: number, name: string) {
    setManualNames((prev) => new Map(prev).set(id, name));
    if (!dashboard.entityIds.includes(id) && dashboard.entityIds.length < MAX_COLORS) {
      dispatch({ type: "dashboard/set", patch: { entityIds: [...dashboard.entityIds, id] } });
    }
  }

  function removeEntity(id: number) {
    dispatch({
      type: "dashboard/set",
      patch: { entityIds: dashboard.entityIds.filter((x) => x !== id) },
    });
  }

  function setKind(entityType: DashboardState["entityType"]) {
    // Area ids and project ids are different namespaces: carrying the picks
    // over would silently compare the wrong places.
    dispatch({ type: "dashboard/set", patch: { entityType, entityIds: [] } });
  }

  // Before the children render: the chips, the lines and the list below all
  // read their colour from this assignment.
  assignEntityColors(dashboard.entityIds);
  const full = dashboard.entityIds.length >= MAX_COLORS;

  return (
    <div className="page">
      <header className="page-head">
        <h1>Compare places over time</h1>
        <p>See how prices, rents and yields moved in the areas and projects you choose, month by month.</p>
      </header>

      <div className="compare-pick">
        <Segments
          label="Kind of place"
          value={dashboard.entityType}
          options={[
            { value: "area", label: "Areas" },
            { value: "project", label: "Projects" },
          ]}
          onChange={setKind}
        />
        <EntityPicker
          kind={dashboard.entityType}
          entityIds={dashboard.entityIds}
          names={names}
          onAdd={addEntity}
          onRemove={removeEntity}
          colors
        />
        {full ? <span className="muted">Eight places is the most a chart can show clearly. Remove one to add another.</span> : null}
      </div>

      {dashboard.entityIds.length === 0 ? (
        <Starters
          onPick={(areas) => {
            setManualNames(new Map(areas.map((a) => [a.id, a.name_en])));
            dispatch({ type: "dashboard/set", patch: { entityType: "area", entityIds: areas.map((a) => a.id) } });
          }}
        />
      ) : (
        <DashboardBody dashboard={dashboard} dispatch={dispatch} names={manualNames} onNames={setResolvedNames} />
      )}
    </div>
  );
}
