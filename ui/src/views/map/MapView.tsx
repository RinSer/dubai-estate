/**
 * The map view: an OSM-tiled MapLibre map with an area choropleth, honest
 * degradation to points where no boundary exists, and project/building pins
 * when the panel is set to show them.
 *
 * Granularity is purely user-driven (the Controls dropdown, or a shared
 * URL) — earlier this also auto-switched on zoom, but that fought a manual
 * choice: picking Buildings and then panning at all (a `zoomend` can fire
 * from float drift during a drag, not just a deliberate scroll-zoom) would
 * silently flip it back to Areas with no click from the user. Removed
 * rather than patched — a control whose value the app overwrites out from
 * under you isn't a control.
 *
 * The map instance is created exactly once (empty dependency array below)
 * and never rebuilt — every reaction to state after that is an imperative
 * `setData`/`setLayoutProperty`/`setPaintProperty` call, driven by
 * `styling.ts`'s pure functions. Recreating the map on every state change
 * would restart tile loading and reset the user's in-progress pan/zoom on
 * every filter tweak.
 *
 * NOTE ON THE PACKAGE'S API: the task brief for this view assumed
 * `import maplibregl from "maplibre-gl"` (a default export). The installed
 * maplibre-gl v6 ships ESM with no default export at all (verified against
 * node_modules/maplibre-gl/dist/maplibre-gl.d.ts — everything is a named
 * export, `Map` included) and this repo's tsconfig has neither
 * `esModuleInterop` nor `allowSyntheticDefaultImports`, so a default import
 * fails `tsc --noEmit` outright. Using named imports instead
 * (`import { Map } from "maplibre-gl"`, aliased to avoid shadowing the
 * built-in `Map`) is the only way this actually compiles against v6.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { Map as MapLibreMap, Popup, setWorkerUrl } from "maplibre-gl";
import type { ErrorEvent as MapLibreErrorEvent, GeoJSONSource, MapLayerMouseEvent, StyleSpecification } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";

// See vite.config.ts's syncMapLibreWorkerAssets() for the full story: MapLibre
// needs its worker script (and that script's own sibling import,
// maplibre-gl-shared.mjs) served from a fixed, unhashed path with both files
// alongside each other — which is what Vite's public/ directory guarantees
// and a normal hashed import cannot. setWorkerUrl() is MapLibre's own
// supported way to point it there, and must run before any Map is
// constructed.
setWorkerUrl("/maplibre-gl-worker.mjs");
import { withHistoryOf, withRecordsOf } from "../../core/openRecords";
import { useStore } from "../../core/store";
import type { MapState } from "../../core/viewstate";
import { ErrorNote, Note, Spinner } from "../../ui/components";
import { displayName } from "../../ui/displayName";
import { formatMoney, formatPct } from "../../ui/format";
import { useTheme } from "../../ui/useTheme";
import { buildingExtrusionLayer, loadBasemapStyle } from "./basemap";
import { Controls } from "./Controls";
import { DetailPanel, type MapSelection, type OpenTarget } from "./DetailPanel";
import { Legend } from "./Legend";
import { useAreasGeo, useBuildingsGeo, useProjectsGeo } from "./queries";
import {
  areaDotFootprints,
  boundsForFeatures,
  buildColorScale,
  buildHeightScale,
  collectMetricValues,
  LAYER_ID,
  METRIC_BY_SEMANTICS,
  metricValue,
  type MetricProperties,
  partitionAreaFeatures,
  SOURCE_ID,
  styleAreaFeatures,
  styleBuildingFeatures,
  styleProjectFeatures,
  type AreaStylingContext,
  type PointStylingContext,
} from "./styling";
import "./map.css";

/**
 * The style the map is constructed with, before the real basemap arrives.
 *
 * `new Map({style})` is synchronous but `loadBasemapStyle` is a fetch, so the
 * map needs *something* to start with. An empty style (no sources, no layers)
 * rather than the old raster: it paints the container background for the few
 * hundred milliseconds before the real style lands, instead of flashing a
 * differently-themed map that is then replaced.
 */
const BOOTSTRAP_STYLE: StyleSpecification = {
  version: 8,
  sources: {},
  layers: [],
};

const EMPTY_FC = { type: "FeatureCollection" as const, features: [] };

/**
 * Where buildings turn from dots into bars. A bar is as wide as a real tower
 * (44 m), which is less than a pixel with the whole city in view: the map
 * looked empty. Dots have a size on screen instead, so they are seen from any
 * distance.
 */
const BUILDING_BARS_ZOOM = 12;
const MAX_ZOOM = 24;

/** Treats a `moveend` echo of our own last dispatched viewport as a no-op,
 * so the state->map sync effect doesn't fight the map->state one and cause
 * jitter. Anything bigger than float noise is a real external change (URL
 * navigation, undo, the encoding toggle's pitch bump) that the map must
 * actually move to. */
function sameViewport(a: MapState["viewport"], b: MapState["viewport"]): boolean {
  return (
    Math.abs(a.lng - b.lng) < 1e-4 &&
    Math.abs(a.lat - b.lat) < 1e-4 &&
    Math.abs(a.zoom - b.zoom) < 0.01 &&
    Math.abs(a.pitch - b.pitch) < 0.5 &&
    Math.abs(a.bearing - b.bearing) < 0.5
  );
}

/**
 * Real OSM building footprints from the basemap's own vector tiles, extruded.
 *
 * Separate from `addSourcesAndLayers` because it is the one layer that depends
 * on the *basemap* style (it borrows its vector source), so it can only be
 * added once a real style has landed — whereas our own data layers must not
 * wait on a network fetch to appear.
 */
function addBasemapExtras(m: MapLibreMap, theme: "light" | "dark") {
  const style = m.getStyle();
  const buildings = style ? buildingExtrusionLayer(style, theme) : null;
  if (!buildings || m.getLayer(buildings.id)) return;
  // Beneath our data layers: city context must never occlude the metric bars.
  const firstOwn = m.getLayer(LAYER_ID.areaFill) ? LAYER_ID.areaFill : undefined;
  m.addLayer(buildings as Parameters<typeof m.addLayer>[0], firstOwn);
}

/**
 * Our own data sources and layers.
 *
 * Runs on first load AND again after every `setStyle`, which destroys them —
 * hence every add is guarded. Idempotence is a requirement here, not a
 * nicety: MapLibre throws on adding a source id that already exists, so an
 * unguarded re-add would turn a theme switch into a crash.
 */
function addSourcesAndLayers(m: MapLibreMap) {
  if (m.getSource(SOURCE_ID.areaPolygons)) return;

  m.addSource(SOURCE_ID.areaPolygons, { type: "geojson", data: EMPTY_FC });
  m.addSource(SOURCE_ID.areaDots, { type: "geojson", data: EMPTY_FC });
  m.addSource(SOURCE_ID.areaDotFootprints, { type: "geojson", data: EMPTY_FC });
  m.addSource(SOURCE_ID.projects, { type: "geojson", data: EMPTY_FC });
  m.addSource(SOURCE_ID.projectFootprints, { type: "geojson", data: EMPTY_FC });
  m.addSource(SOURCE_ID.buildings, { type: "geojson", data: EMPTY_FC });
  m.addSource(SOURCE_ID.buildingFootprints, { type: "geojson", data: EMPTY_FC });

  // Flat fill — the `color` encoding.
  m.addLayer({
    id: LAYER_ID.areaFill,
    type: "fill",
    source: SOURCE_ID.areaPolygons,
    paint: { "fill-color": ["get", "_color"], "fill-opacity": 0.75 },
  });
  m.addLayer({
    id: LAYER_ID.areaOutline,
    type: "line",
    source: SOURCE_ID.areaPolygons,
    paint: { "line-color": "#5a666c", "line-width": 0.75 },
  });
  // 3D extrusion — the `height` encoding. Hidden until selected; needs pitch
  // > 0 to read as height rather than a flat shape from directly overhead
  // (Controls.tsx bumps pitch when this is switched on).
  m.addLayer({
    id: LAYER_ID.areaExtrusion,
    type: "fill-extrusion",
    source: SOURCE_ID.areaPolygons,
    paint: {
      "fill-extrusion-color": ["get", "_color"],
      "fill-extrusion-height": ["get", "_height"],
      "fill-extrusion-opacity": 0.85,
    },
    layout: { visibility: "none" },
  });
  // Areas with no boundary: a circle in `color` encoding, an extruded
  // footprint bar in `height` encoding (areaDotExtrusion, right below) — the
  // never-a-fabricated-shape honesty signal lives in the footprint being a
  // synthesized square rather than a real boundary, not in staying a flat
  // dot: a sized circle at a tilted camera reads as a floating coin next to
  // every genuinely extruded polygon around it, not as "no data here".
  m.addLayer({
    id: LAYER_ID.areaDots,
    type: "circle",
    source: SOURCE_ID.areaDots,
    paint: {
      "circle-color": ["get", "_color"],
      "circle-radius": ["get", "_radius"],
      "circle-stroke-width": 1.5,
      "circle-stroke-color": "#ffffff",
    },
  });
  m.addLayer({
    id: LAYER_ID.areaDotExtrusion,
    type: "fill-extrusion",
    source: SOURCE_ID.areaDotFootprints,
    paint: {
      "fill-extrusion-color": ["get", "_color"],
      "fill-extrusion-height": ["get", "_height"],
      "fill-extrusion-opacity": 0.85,
    },
    layout: { visibility: "none" },
  });
  // Projects and buildings: a flat dot for `color` encoding, an extruded
  // footprint bar for `height` — the same two-layer, one-toggle pattern as
  // areas' fill/fill-extrusion pair, just swapping a synthesized footprint
  // for a real boundary. Colour comes from `_color` (the metric scale) on
  // both layers now, not precision — precision is surfaced separately as a
  // tooltip/detail-panel warning, never as a different colour or mark (see
  // styling.ts's point-styling section for why).
  m.addLayer({
    id: LAYER_ID.projects,
    type: "circle",
    source: SOURCE_ID.projects,
    paint: {
      "circle-color": ["get", "_color"],
      "circle-radius": 6,
      "circle-stroke-width": 1,
      "circle-stroke-color": "#ffffff",
    },
    layout: { visibility: "none" },
  });
  m.addLayer({
    id: LAYER_ID.projectExtrusion,
    type: "fill-extrusion",
    source: SOURCE_ID.projectFootprints,
    paint: {
      "fill-extrusion-color": ["get", "_color"],
      "fill-extrusion-height": ["get", "_height"],
      "fill-extrusion-opacity": 0.9,
    },
    layout: { visibility: "none" },
  });
  m.addLayer({
    id: LAYER_ID.buildings,
    type: "circle",
    source: SOURCE_ID.buildings,
    paint: {
      "circle-color": ["get", "_color"],
      // Thousands of them share one screen from afar, so they start small.
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 9, 2.5, 13, 5],
      "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 9, 0, 13, 1],
      "circle-stroke-color": "#ffffff",
    },
    layout: { visibility: "none" },
  });
  m.addLayer({
    id: LAYER_ID.buildingExtrusion,
    type: "fill-extrusion",
    source: SOURCE_ID.buildingFootprints,
    minzoom: BUILDING_BARS_ZOOM,
    paint: {
      "fill-extrusion-color": ["get", "_color"],
      "fill-extrusion-height": ["get", "_height"],
      "fill-extrusion-opacity": 0.9,
    },
    layout: { visibility: "none" },
  });
}

export function MapView() {
  const map = useStore((s) => s.state.map);
  const dispatch = useStore((s) => s.dispatch);
  const { resolved: theme } = useTheme();

  // At most one of these is ever non-null (selectOnly, below, enforces it at
  // every dispatch site) — this just turns that invariant into the single
  // discriminated value DetailPanel actually wants, in one place.
  const selection: MapSelection | null =
    map.selectedAreaId !== null
      ? { kind: "area", id: map.selectedAreaId }
      : map.selectedProjectId !== null
        ? { kind: "project", id: map.selectedProjectId }
        : map.selectedBuildingId !== null
          ? { kind: "building", id: map.selectedBuildingId }
          : null;

  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const lastSyncedViewport = useRef<MapState["viewport"] | null>(null);
  const [ready, setReady] = useState(false);
  /**
   * Set when MapLibre itself reports a failure — most importantly, a denied
   * WebGL context (browsers cap concurrent contexts; MapLibre's own
   * `_setupPainter` fires an "error" event and silently leaves the map
   * paintable-but-blank when the browser refuses one, with nothing else in
   * the app any the wiser). Previously invisible: `load` still fires, data
   * still "loads" into sources, the canvas just never draws anything. This
   * turns that into a visible, at-least-diagnosable message instead of a
   * silently blank map.
   */
  const [initError, setInitError] = useState<string | null>(null);
  /**
   * Bumped every time a basemap style is installed.
   *
   * `setStyle` destroys every source and layer that is not part of the new
   * style — including all of ours — so after a theme switch the map is not
   * merely restyled, it is empty. Carrying this in the data effects' dependency
   * arrays is what re-pushes each source's data afterwards. Without it the
   * first theme change silently blanks the map: no error, no failed request,
   * just no data.
   */
  const [styleEpoch, setStyleEpoch] = useState(0);
  /**
   * Whether the map holds a loaded style right now. False from `setStyle` until
   * the new style lands; touching a layer in between makes MapLibre throw, and
   * an error thrown in an effect takes the whole page down. A ref, because the
   * effects below may already be queued when `setStyle` is called. Work skipped
   * meanwhile is redone when `styleEpoch` moves.
   */
  const styled = useRef(false);
  const handlersBound = useRef(false);
  /** One reused Popup instance for the project/building hover tooltip, rather
   * than a new one per hover — MapLibre Popups are real DOM nodes, and
   * creating one per `mouseenter` across a layer with thousands of features
   * would churn the DOM continuously while panning. */
  const hoverPopup = useRef<Popup | null>(null);
  /** The last selection key the camera was fit to — see the fitBounds effect
   * below for why this must be more than just "did selectedIds change". */
  const lastFittedSelection = useRef<string | null>(null);

  const areasQuery = useAreasGeo(map);
  const projectsQuery = useProjectsGeo(map.granularity === "projects", map);
  const buildingsQuery = useBuildingsGeo(map.granularity === "buildings", map);

  /**
   * Real names for whatever's in `map.selectedIds`, for the Selection
   * picker's chips — resolved from whichever `/geo/*` payload matches the
   * current granularity, which is already scoped to exactly these ids in
   * "selected" mode (styling.ts's `selectedIdsParam`), so this needs no
   * request of its own.
   */
  const selectionNames = useMemo(() => {
    const names = new Map<number, string>();
    if (map.granularity === "areas") {
      for (const f of areasQuery.data?.features ?? []) names.set(f.properties.area_id, f.properties.name_en);
    } else if (map.granularity === "projects") {
      for (const f of projectsQuery.data?.features ?? [])
        names.set(f.properties.project_id, f.properties.name_en);
    } else {
      for (const f of buildingsQuery.data?.features ?? [])
        names.set(f.properties.building_id, f.properties.name_en);
    }
    return names;
  }, [map.granularity, areasQuery.data, projectsQuery.data, buildingsQuery.data]);

  // ---- create the map once ----
  useEffect(() => {
    if (!containerRef.current) return;
    const initial = useStore.getState().state.map.viewport;
    lastSyncedViewport.current = initial;

    const m = new MapLibreMap({
      container: containerRef.current,
      style: BOOTSTRAP_STYLE,
      center: [initial.lng, initial.lat],
      zoom: initial.zoom,
      pitch: initial.pitch,
      bearing: initial.bearing,
      // MapLibre's WebGL context defaults to no MSAA, which leaves every
      // polygon edge — and especially the height encoding's fill-extrusion
      // blocks — with hard, jagged pixel steps ("looks like Minecraft").
      // This is the fix, not a paint-property tweak: it's a rasterizer
      // setting, not something any layer's paint spec controls. This
      // installed version (v6) nests it under canvasContextAttributes rather
      // than a top-level `antialias` (verified against maplibre-gl.d.ts).
      canvasContextAttributes: { antialias: true },
    });
    mapRef.current = m;

    // See `initError`'s doc comment: this is the one listener that makes a
    // denied-WebGL-context failure visible instead of a silently blank
    // canvas. MapLibre's `error` event also fires for other, more transient
    // failures (a tile request 404, etc.) — filtering to GL/context-shaped
    // messages keeps this from flashing a scary banner over an ordinary
    // network hiccup elsewhere in the style.
    m.on("error", (e: MapLibreErrorEvent) => {
      const message = e.error?.message ?? "";
      if (/webgl|context/i.test(message)) {
        setInitError(message);
      }
    });

    m.on("load", () => {
      // Our data layers go in immediately, against the bootstrap style, rather
      // than waiting for the basemap fetch: the choropleth is the product and
      // should not be gated on a third-party CDN. The basemap slides in
      // underneath when it arrives.
      addSourcesAndLayers(m);
      styled.current = true;

      // Bound exactly once, and deliberately NOT re-bound after a restyle.
      // MapLibre's layer-scoped listeners live on the Map, not on the layer,
      // and resolve the layer by id at event time — so they survive a layer
      // being removed and re-added. Re-binding them per restyle would instead
      // stack duplicates and dispatch the same click twice.
      if (!handlersBound.current) {
        handlersBound.current = true;

        // Exactly one of the three selected*Id fields is ever non-null: every
        // click clears the other two, so only one DetailPanel is ever open —
        // clicking a project while an area's panel is showing replaces it
        // rather than stacking a second panel or leaving a stale one behind.
        const selectOnly = (patch: Partial<MapState>) =>
          useStore.getState().dispatch({
            type: "map/set",
            patch: { selectedAreaId: null, selectedProjectId: null, selectedBuildingId: null, ...patch },
          });

        const handleAreaClick = (e: MapLayerMouseEvent) => {
          const id = e.features?.[0]?.properties?.area_id;
          if (typeof id === "number") selectOnly({ selectedAreaId: id });
        };
        const handleProjectClick = (e: MapLayerMouseEvent) => {
          const id = e.features?.[0]?.properties?.project_id;
          if (typeof id === "number") selectOnly({ selectedProjectId: id });
        };
        const handleBuildingClick = (e: MapLayerMouseEvent) => {
          const id = e.features?.[0]?.properties?.building_id;
          if (typeof id === "number") selectOnly({ selectedBuildingId: id });
        };

        const clickableLayers: Array<[string, (e: MapLayerMouseEvent) => void]> = [
          [LAYER_ID.areaFill, handleAreaClick],
          [LAYER_ID.areaExtrusion, handleAreaClick],
          [LAYER_ID.areaDots, handleAreaClick],
          [LAYER_ID.areaDotExtrusion, handleAreaClick],
          [LAYER_ID.projects, handleProjectClick],
          [LAYER_ID.projectExtrusion, handleProjectClick],
          [LAYER_ID.buildings, handleBuildingClick],
          [LAYER_ID.buildingExtrusion, handleBuildingClick],
        ];
        for (const [id, handler] of clickableLayers) {
          m.on("click", id, handler);
          m.on("mouseenter", id, () => {
            m.getCanvas().style.cursor = "pointer";
          });
          m.on("mouseleave", id, () => {
            m.getCanvas().style.cursor = "";
          });
        }

        // Name and figure under the pointer, on every kind of place. A project
        // that only stands at its area's centre says so here too.
        const buildTooltipHTML = (props: MetricProperties & { name_en?: string; is_precise?: boolean }): string => {
          const { semantics } = useStore.getState().state.map;
          const value = metricValue(props, semantics);
          const { unit } = METRIC_BY_SEMANTICS[semantics];
          const wrap = document.createElement("div");
          const line = (tag: string, text: string) => {
            const el = document.createElement(tag);
            el.textContent = text; // names come from the database: text, never HTML
            wrap.appendChild(el);
          };
          line("strong", displayName(props.name_en));
          line("div", value === null ? "No records" : unit === "%" ? formatPct(value) : `${formatMoney(value)} ${unit}`);
          if (props.is_precise === false) line("div", "Approximate location: the centre of its area");
          return wrap.outerHTML;
        };
        const handlePointHover = (e: MapLayerMouseEvent) => {
          const f = e.features?.[0];
          if (!f) return;
          hoverPopup.current ??= new Popup({ closeButton: false, closeOnClick: false, offset: 10 });
          hoverPopup.current
            .setLngLat(e.lngLat)
            .setHTML(buildTooltipHTML(f.properties as MetricProperties))
            .addTo(m);
        };
        const handlePointLeave = () => {
          hoverPopup.current?.remove();
        };
        for (const [id] of clickableLayers) {
          m.on("mousemove", id, handlePointHover);
          m.on("mouseleave", id, handlePointLeave);
        }
      }
      setReady(true);
    });

    // Camera moves fire continuously while dragging; only the settled
    // position is worth writing back (store.ts already excludes
    // viewport-only patches from undo history for the same reason).
    m.on("moveend", () => {
      const c = m.getCenter();
      const vp = { lng: c.lng, lat: c.lat, zoom: m.getZoom(), pitch: m.getPitch(), bearing: m.getBearing() };
      lastSyncedViewport.current = vp;
      useStore.getState().dispatch({ type: "map/set", patch: { viewport: vp } });
    });

    return () => {
      hoverPopup.current?.remove();
      hoverPopup.current = null;
      try {
        m.remove();
      } catch {
        // MapLibre's own remove() calls this.painter.destroy() unguarded —
        // if the browser denied this map a WebGL context in the first place
        // (initError above), painter was never assigned and remove() throws
        // before it reaches the line that actually frees the GPU context
        // slot. Swallowing here is what stops one failed mount from leaking
        // its slot and making the NEXT mount fail too — the real fix for
        // the "map goes blank, needs several reloads" report.
      }
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentionally once; see file header
  }, []);

  // ---- basemap: install on mount, reinstall on theme change ----
  //
  // The re-add is the whole point. `setStyle` replaces the style wholesale, so
  // every source and layer this component added is gone afterwards; a naive
  // "just call setStyle" leaves a correctly-themed but permanently empty map.
  // `diff: false` forces that wipe to be deterministic rather than letting
  // MapLibre attempt a partial diff between two unrelated vendor styles — the
  // partial case is the one that produces half-migrated, hard-to-reproduce
  // states.
  useEffect(() => {
    const m = mapRef.current;
    if (!m) return;
    let cancelled = false;

    (async () => {
      let style;
      try {
        style = await loadBasemapStyle(theme);
      } catch {
        // A basemap that fails to load must not take the data with it: the
        // choropleth is the product, the basemap is context. Leave whatever is
        // currently installed and carry on.
        return;
      }
      if (cancelled || !mapRef.current) return;

      const onceStyled = () => {
        if (cancelled || !mapRef.current) return;
        addSourcesAndLayers(m); // wiped by setStyle — put them back
        addBasemapExtras(m, theme);
        styled.current = true;
        setReady(true);
        setStyleEpoch((e) => e + 1);
      };
      styled.current = false;
      m.once("styledata", onceStyled);
      m.setStyle(style, { diff: false });
    })();

    return () => {
      cancelled = true;
    };
  }, [theme]);

  // ---- external viewport changes (URL nav, undo, the height-pitch bump) ----
  useEffect(() => {
    const m = mapRef.current;
    if (!m) return;
    const vp = map.viewport;
    if (lastSyncedViewport.current && sameViewport(lastSyncedViewport.current, vp)) return;
    lastSyncedViewport.current = vp;
    m.jumpTo({ center: [vp.lng, vp.lat], zoom: vp.zoom, pitch: vp.pitch, bearing: vp.bearing });
  }, [map.viewport]);

  // ---- layer visibility: which granularity + which encoding ----
  useEffect(() => {
    const m = mapRef.current;
    if (!m || !ready || !styled.current) return;
    const showAreas = map.granularity === "areas";
    m.setLayoutProperty(LAYER_ID.areaOutline, "visibility", showAreas ? "visible" : "none");
    m.setLayoutProperty(
      LAYER_ID.areaFill,
      "visibility",
      showAreas && map.encoding === "color" ? "visible" : "none",
    );
    m.setLayoutProperty(
      LAYER_ID.areaExtrusion,
      "visibility",
      showAreas && map.encoding === "height" ? "visible" : "none",
    );
    // Boundary-less areas: a flat dot in `color`, an extruded footprint bar
    // in `height` — the same one-toggle pattern as the boundary polygons
    // just above, and as projects/buildings further down.
    m.setLayoutProperty(
      LAYER_ID.areaDots,
      "visibility",
      showAreas && map.encoding === "color" ? "visible" : "none",
    );
    m.setLayoutProperty(
      LAYER_ID.areaDotExtrusion,
      "visibility",
      showAreas && map.encoding === "height" ? "visible" : "none",
    );
    const showProjects = map.granularity === "projects";
    m.setLayoutProperty(
      LAYER_ID.projects,
      "visibility",
      showProjects && map.encoding === "color" ? "visible" : "none",
    );
    m.setLayoutProperty(
      LAYER_ID.projectExtrusion,
      "visibility",
      showProjects && map.encoding === "height" ? "visible" : "none",
    );
    const showBuildings = map.granularity === "buildings";
    // Unlike projects, the dots stay on in `height` too, up to the zoom where
    // the bars are wide enough to see.
    m.setLayoutProperty(LAYER_ID.buildings, "visibility", showBuildings ? "visible" : "none");
    m.setLayerZoomRange(
      LAYER_ID.buildings,
      0,
      map.encoding === "height" ? BUILDING_BARS_ZOOM : MAX_ZOOM,
    );
    m.setLayoutProperty(
      LAYER_ID.buildingExtrusion,
      "visibility",
      showBuildings && map.encoding === "height" ? "visible" : "none",
    );
    // styleEpoch: layer visibility is a property of a layer object that
    // setStyle just destroyed and addSourcesAndLayers recreated at its
    // default visibility, so it has to be reapplied after every restyle.
  }, [ready, styleEpoch, map.granularity, map.encoding]);

  // ---- area data: partition, scale, style, push to sources ----
  useEffect(() => {
    const m = mapRef.current;
    if (!m || !ready || !styled.current) return;
    const { polygons, dots } = partitionAreaFeatures(areasQuery.data);
    const values = collectMetricValues([...polygons, ...dots], map.semantics);
    const ctx: AreaStylingContext = {
      semantics: map.semantics,
      encoding: map.encoding,
      colorScale: buildColorScale(values),
      heightScale: buildHeightScale(values),
    };
    const polySource = m.getSource(SOURCE_ID.areaPolygons) as GeoJSONSource | undefined;
    const dotSource = m.getSource(SOURCE_ID.areaDots) as GeoJSONSource | undefined;
    const dotFootprintSource = m.getSource(SOURCE_ID.areaDotFootprints) as GeoJSONSource | undefined;
    polySource?.setData({ type: "FeatureCollection", features: styleAreaFeatures(polygons, ctx) });
    const styledDots = styleAreaFeatures(dots, ctx);
    dotSource?.setData({ type: "FeatureCollection", features: styledDots });
    dotFootprintSource?.setData({
      type: "FeatureCollection",
      features: areaDotFootprints(styledDots),
    });
  }, [ready, styleEpoch, areasQuery.data, map.semantics, map.encoding]);

  // ---- project points: style as dots AND as footprint bars, one pass ----
  // Both sources are kept in sync regardless of `map.encoding` — cheap (the
  // same styled properties, just two geometries) and it means flipping
  // encoding never has to wait on a refetch.
  useEffect(() => {
    const m = mapRef.current;
    if (!m || !ready || !styled.current) return;
    const features = projectsQuery.data?.features ?? [];
    const values = collectMetricValues(features, map.semantics);
    const ctx: PointStylingContext = {
      semantics: map.semantics,
      colorScale: buildColorScale(values),
      heightScale: buildHeightScale(values),
    };
    const { dots, footprints } = styleProjectFeatures(features, ctx);
    (m.getSource(SOURCE_ID.projects) as GeoJSONSource | undefined)?.setData({
      type: "FeatureCollection",
      features: dots,
    });
    (m.getSource(SOURCE_ID.projectFootprints) as GeoJSONSource | undefined)?.setData({
      type: "FeatureCollection",
      features: footprints,
    });
  }, [ready, styleEpoch, projectsQuery.data, map.semantics]);

  // ---- building points: same two-geometry styling as projects ----
  useEffect(() => {
    const m = mapRef.current;
    if (!m || !ready || !styled.current) return;
    const features = buildingsQuery.data?.features ?? [];
    // Sales-only, unconditionally: buildings never carry rent/yield keys, so
    // asking for those semantics here just yields "no data" everywhere —
    // the honest outcome (styling.ts's MetricProperties doc comment), not a
    // bug to special-case.
    const values = collectMetricValues(features, map.semantics);
    const ctx: PointStylingContext = {
      semantics: map.semantics,
      colorScale: buildColorScale(values),
      heightScale: buildHeightScale(values),
    };
    const { dots, footprints } = styleBuildingFeatures(features, ctx);
    (m.getSource(SOURCE_ID.buildings) as GeoJSONSource | undefined)?.setData({
      type: "FeatureCollection",
      features: dots,
    });
    (m.getSource(SOURCE_ID.buildingFootprints) as GeoJSONSource | undefined)?.setData({
      type: "FeatureCollection",
      features: footprints,
    });
  }, [ready, styleEpoch, buildingsQuery.data, map.semantics]);

  // ---- auto-fit the camera when a NEW selection is made ----
  //
  // What lets "show me Dubai Marina and JVC on the map" work without the
  // copilot doing bounds math of its own (docs: the agent sets selectedIds,
  // exactly what a user picking entities would set, and gets the same
  // camera behaviour for free). Keyed on the selection's own contents, not
  // on every data refetch — an unrelated usage/date-range change re-fetches
  // the same scoped entities and must not re-snap the camera the user may
  // have since panned away from.
  useEffect(() => {
    const m = mapRef.current;
    if (!m || !ready) return;
    if (map.selectedIds.length === 0) {
      // Reset so picking again later (even the same ids) fits again —
      // leaving stale here would otherwise skip that refit.
      lastFittedSelection.current = null;
      return;
    }
    const key = `${map.granularity}:${[...map.selectedIds].sort((a, b) => a - b).join(",")}`;
    if (lastFittedSelection.current === key) return;

    const data =
      map.granularity === "areas"
        ? areasQuery.data
        : map.granularity === "projects"
          ? projectsQuery.data
          : buildingsQuery.data;
    if (!data) return; // wait for the scoped fetch to land rather than fit to nothing

    const bounds = boundsForFeatures(data.features);
    if (!bounds) return;
    lastFittedSelection.current = key;
    m.fitBounds(bounds, { padding: 60, maxZoom: 15, duration: 600 });
  }, [ready, map.selectedIds, map.granularity, areasQuery.data, projectsQuery.data, buildingsQuery.data]);

  function openTarget(target: OpenTarget) {
    if (!selection) return;
    const { state } = useStore.getState();
    const next =
      target === "history"
        ? selection.kind === "building"
          ? state // buildings have no monthly history, and are not offered one
          : withHistoryOf(state, selection.kind, [selection.id])
        : withRecordsOf(state, target === "sales" ? "transactions" : "rents", selection.kind, selection.id);
    dispatch({ type: "replace", state: next });
  }

  return (
    <div className="map-root">
      <div ref={containerRef} className="map-canvas" />

      <div className="map-overlay map-overlay-left">
        <Controls
          selectionNames={selectionNames}
          legend={
            <Legend
              granularity={map.granularity}
              encoding={map.encoding}
              areas={areasQuery.data}
              projects={projectsQuery.data}
              buildings={buildingsQuery.data}
              semantics={map.semantics}
            />
          }
        />
        {initError ? (
          <Note tone="bad">
            The map could not start ({initError}). Reload the page, or close other tabs that show maps or 3D.
          </Note>
        ) : null}
        {areasQuery.isError ? <ErrorNote error={areasQuery.error} /> : null}
        {map.granularity === "buildings" && buildingsQuery.isError ? (
          <ErrorNote
            error={buildingsQuery.error}
            onPickArea={(id) => dispatch({ type: "map/set", patch: { selectedAreaId: id } })}
          />
        ) : null}
        {!ready || areasQuery.isLoading || projectsQuery.isFetching || buildingsQuery.isFetching ? (
          <div className="map-status">
            <Spinner label="Loading the map…" />
          </div>
        ) : null}
      </div>

      {selection ? (
        <div className="map-overlay map-overlay-right">
          <DetailPanel
            selection={selection}
            areas={areasQuery.data}
            projects={projectsQuery.data}
            buildings={buildingsQuery.data}
            semantics={map.semantics}
            onOpen={openTarget}
            onClose={() =>
              dispatch({
                type: "map/set",
                patch: { selectedAreaId: null, selectedProjectId: null, selectedBuildingId: null },
              })
            }
          />
        </div>
      ) : null}
    </div>
  );
}
