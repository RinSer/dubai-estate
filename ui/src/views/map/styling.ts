/**
 * Pure map logic: metric selection, colour/height scales, the polygon/dot
 * split, and query-param building.
 *
 * Kept free of MapLibre and React entirely (docs/UI_PLAN.md's testability
 * goal, sharpened by a hard constraint here: jsdom has no WebGL, so a real
 * map can't be constructed in a test at all). Every decision that determines
 * *what the map should show* lives here as a plain function over plain data,
 * so it's covered without a browser. MapView.tsx's job is reduced to piping
 * these results into `source.setData` and `map.setPaintProperty` calls.
 */

import { extent } from "d3-array";
import { scaleLinear, scaleQuantile } from "d3-scale";
import type { EntityKind } from "../../core/queries";
import type { QueryValue } from "../../core/client";
import type { MapGranularity, MapState, MapSemantics } from "../../core/viewstate";
import type {
  AreaFeature,
  AreaFeatureCollection,
  AreaProperties,
  BuildingFeature,
  GeoGeometry,
  GeoPolygonGeometry,
  ProjectFeature,
} from "./types";

// ------------------------------------------------------------- numeric coercion

/**
 * Most of this API sends Postgres NUMERIC as a JSON string; `/geo/areas`
 * currently doesn't (types.ts). Coercing unconditionally means this view
 * survives either serialisation without a silent NaN collapsing the colour
 * scale's domain — the exact bug the task brief warns about.
 */
export function toNumberOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

// ------------------------------------------------------------------ metrics

export interface MetricSpec {
  field: "sale_median_price_m2" | "rent_median_annual_m2" | "gross_yield_pct";
  countField: "sale_cnt" | "rent_cnt";
  label: string;
  unit: string;
}

/** Which mart column each semantics mode paints, and how to label it. */
export const METRIC_BY_SEMANTICS: Record<MapSemantics, MetricSpec> = {
  sales: {
    field: "sale_median_price_m2",
    countField: "sale_cnt",
    label: "Sale price",
    unit: "AED/m²",
  },
  rents: {
    field: "rent_median_annual_m2",
    countField: "rent_cnt",
    label: "Annual rent",
    unit: "AED/m²/yr",
  },
  yield: {
    field: "gross_yield_pct",
    countField: "sale_cnt",
    label: "Gross yield",
    unit: "%",
  },
};

/**
 * The subset of {Area,Project,Building}Properties that carries a metric.
 *
 * Areas and projects send the full group; buildings send only the sales
 * fields and never declare the rent/yield keys at all (permanently — see
 * `BuildingProperties`'s doc comment). All three still satisfy this
 * structurally: TypeScript only requires the properties a type DOES declare
 * to match, so a building's properties — which simply never mention
 * `rent_median_annual_m2` — are still assignable here. That is what lets one
 * function style all three granularities without a cast.
 */
export interface MetricProperties {
  usage?: string | null;
  sale_median_price_m2?: number | string | null;
  sale_cnt?: number | string | null;
  rent_median_annual_m2?: number | string | null;
  rent_cnt?: number | string | null;
  gross_yield_pct?: number | string | null;
}

/**
 * The metric value for one feature under the current semantics, or `null`.
 *
 * `null` means two different things get merged deliberately at this layer:
 * "no qualifying mart row" (the properties key is absent) and "a
 * non-finite/blank value" (defensive — hasn't been observed live, but a
 * NUMERIC column can carry NULL). Both mean the same thing to a renderer:
 * there is nothing to plot. What must NOT be merged in here is 0 — a real,
 * observed value (gross_yield_pct legitimately hits 0 for some areas) — so
 * this returns `0`, not `null`, when the field is present and zero.
 *
 * Asking for `rents`/`yield` on a building's properties (which never carry
 * those keys) falls through the same "absent" path as an area with no
 * qualifying row — `undefined` and a missing key read identically here,
 * which is the correct behaviour: both mean "nothing to plot."
 */
export function metricValue(props: MetricProperties, semantics: MapSemantics): number | null {
  return toNumberOrNull(props[METRIC_BY_SEMANTICS[semantics].field]);
}

export function sampleCount(props: MetricProperties, semantics: MapSemantics): number | null {
  return toNumberOrNull(props[METRIC_BY_SEMANTICS[semantics].countField]);
}

// ------------------------------------------------------------ dot vs polygon

export interface PartitionedAreas {
  polygons: AreaFeature[];
  dots: AreaFeature[];
}

/**
 * Split area features by whether they carry a real boundary.
 *
 * This is the load-bearing honesty check (task brief): `has_boundary: false`
 * means the geometry MapLibre received is already a centroid fallback (the
 * API's own `geo_level=polygon` behaviour), never a synthesized shape. Every
 * feature lands in exactly one bucket — nothing is dropped, and nothing
 * without a boundary is ever routed to the polygon layer, which would
 * silently render a fabricated area outline.
 */
export function partitionAreaFeatures(fc: AreaFeatureCollection | undefined | null): PartitionedAreas {
  const polygons: AreaFeature[] = [];
  const dots: AreaFeature[] = [];
  for (const f of fc?.features ?? []) {
    (f.properties.has_boundary ? polygons : dots).push(f);
  }
  return { polygons, dots };
}

/** Every non-null metric value across a set of features, for scale domains. */
export function collectMetricValues(
  features: { properties: MetricProperties }[],
  semantics: MapSemantics,
): number[] {
  const out: number[] = [];
  for (const f of features) {
    const v = metricValue(f.properties, semantics);
    if (v !== null) out.push(v);
  }
  return out;
}

// --------------------------------------------------------------- colour ramp

/**
 * Five-stop red ramp, light to dark — chosen over the app's own ochre accent
 * (`--accent`, theme.css) on direct request, so the choropleth's colour
 * carries only "how expensive," never doubling as the app's own interactive-
 * element accent (which stays ochre everywhere else, e.g. buttons).
 */
export const RED_RAMP = ["#fdece8", "#f3b3a3", "#e37a5e", "#c63f2e", "#7a1f16"];

/**
 * Sentinel for "no metric value" — deliberately a cool grey outside the warm
 * ramp entirely, so it can never be mistaken for a real (possibly low) value
 * on the ramp. This is what makes "no data" visibly different from "zero"
 * (task brief) at the colour layer, on top of the `null`-vs-`0` split
 * `metricValue` already makes.
 */
export const NO_DATA_COLOR = "#9aa5a9";

export type ColorScale = ReturnType<typeof scaleQuantile<string>>;

/**
 * Quantile rather than linear: sale price per m² is heavily right-skewed
 * (live domain ran ~511 to ~102,728 AED/m²), so a linear scale would paint
 * almost everything the same pale colour and reserve the dark end for a
 * handful of outliers. Quantile buckets keep every bucket populated and the
 * map legible, at the cost of the legend showing data-dependent breakpoints
 * rather than round numbers — worth it here.
 */
export function buildColorScale(values: number[]): ColorScale | null {
  if (values.length === 0) return null;
  return scaleQuantile<string>().domain(values).range(RED_RAMP);
}

export function colorForValue(scale: ColorScale | null, value: number | null): string {
  if (value === null || !scale) return NO_DATA_COLOR;
  return scale(value);
}

export interface LegendStop {
  color: string;
  from: number;
  to: number;
}

/** Real, data-derived bucket boundaries for the legend — never invented. */
export function legendStops(scale: ColorScale): LegendStop[] {
  return scale.range().map((color) => {
    const [from, to] = scale.invertExtent(color);
    return { color, from, to };
  });
}

// ---------------------------------------------------------- height encoding

const MIN_EXTRUSION_M = 200;
const MAX_EXTRUSION_M = 6000;
/** Fixed dot size in `color` encoding, and for areas with no metric value. */
export const DOT_RADIUS_FLAT = 6;

export function buildHeightScale(values: number[]): ((v: number) => number) | null {
  if (values.length === 0) return null;
  const [lo, hi] = extent(values);
  if (lo === undefined || hi === undefined) return null;
  if (lo === hi) return () => MIN_EXTRUSION_M;
  const s = scaleLinear().domain([lo, hi]).range([MIN_EXTRUSION_M, MAX_EXTRUSION_M]).clamp(true);
  return (v: number) => s(v);
}

// --------------------------------------------------------- feature styling

/** Extra properties this view injects into every area feature before handing
 * it to MapLibre, so paint expressions are trivial `['get', '_x']` lookups
 * instead of re-deriving colour/height inside a GL expression. */
export interface StyledAreaProperties extends AreaProperties {
  _metricValue: number | null;
  _sample: number | null;
  _color: string;
  _height: number;
  _radius: number;
}

export interface StyledAreaFeature extends Omit<AreaFeature, "properties"> {
  properties: StyledAreaProperties;
}

export interface AreaStylingContext {
  semantics: MapSemantics;
  encoding: MapState["encoding"];
  colorScale: ColorScale | null;
  heightScale: ((v: number) => number) | null;
}

export function styleAreaFeatures(features: AreaFeature[], ctx: AreaStylingContext): StyledAreaFeature[] {
  return features.map((f) => {
    const value = metricValue(f.properties, ctx.semantics);
    const wantsHeight = ctx.encoding === "height" && value !== null;
    return {
      ...f,
      properties: {
        ...f.properties,
        _metricValue: value,
        _sample: sampleCount(f.properties, ctx.semantics),
        _color: colorForValue(ctx.colorScale, value),
        _height: wantsHeight && ctx.heightScale ? ctx.heightScale(value) : 0,
        // Flat always: the dot circle layer only ever renders in `color`
        // encoding now (a boundary-less area gets a real extruded bar in
        // `height` encoding instead, via areaDotFootprints below — a sized
        // flat circle read as a confusing "floating coin" next to genuinely
        // extruded polygons at a tilted camera).
        _radius: DOT_RADIUS_FLAT,
      },
    };
  });
}

/**
 * Synthesizes a footprint polygon for each boundary-less area "dot" feature,
 * for the `height` encoding's extrusion layer — the exact same treatment
 * `styleProjectFeatures`/`styleBuildingFeatures` give point-only projects and
 * buildings (`pointToFootprint`), applied one level up so an area without a
 * real boundary reads as a genuine 3D bar in height mode too, not a flat
 * dot floating at ground level while every boundary-having area around it is
 * properly extruded.
 */
export const AREA_FOOTPRINT_M = 180;

export interface StyledAreaFootprint {
  type: "Feature";
  id?: number;
  geometry: GeoPolygonGeometry;
  properties: StyledAreaProperties;
}

export function areaDotFootprints(dots: StyledAreaFeature[]): StyledAreaFootprint[] {
  return dots.map((f) => {
    const [lng, lat] = f.geometry.coordinates as [number, number];
    return {
      type: "Feature",
      id: f.id,
      geometry: pointToFootprint(lng, lat, AREA_FOOTPRINT_M),
      properties: f.properties,
    };
  });
}

// ------------------------------------------ project / building point styling

/**
 * Projects and buildings arrive as single points, never a footprint — checked
 * directly against the live database before choosing this approach:
 * `dim_project.location` and `dim_building.location` are both PostGIS `Point`
 * columns, full stop, with no shape stored anywhere for us to reuse. A 3D bar
 * still needs a polygon to extrude, so this builds a small synthetic square
 * around the point.
 *
 * Every project and building renders as a bar, precise geocode or coarse
 * fallback alike — deliberately NOT split into "bar vs dot" the way areas
 * split into "boundary vs centroid". Splitting the mark type here would make
 * a coarse project look broken rather than approximate, and roughly 1 in 4
 * project points is the area-centroid fallback (`geo_match_method ===
 * "area_centroid"`), which is too common to render as a visibly degraded
 * shape. The honesty requirement is met a different way instead: the
 * precision signal (`is_precise` / `geo_match_method`) rides through
 * unchanged on every styled feature, and MapView surfaces it as an explicit
 * "Approximate location" warning in the hover tooltip and detail panel —
 * visible on inspection, never implied by a different mark.
 *
 * Equirectangular approximation, not a great-circle buffer: Dubai spans well
 * under one degree of latitude, so the distortion is negligible at this
 * scale, and hand-rolling ~15 lines here matches this repo's own precedent
 * (`elt/src/dxb/osm_geo/geojson_wkt.py`) of not reaching for turf.js/shapely
 * for a single narrow geometry need.
 */
const EARTH_RADIUS_M = 6_371_000;

export function pointToFootprint(lng: number, lat: number, radiusM: number): GeoPolygonGeometry {
  const latRad = (lat * Math.PI) / 180;
  const dLat = (radiusM / EARTH_RADIUS_M) * (180 / Math.PI);
  // Longitude degrees shrink toward the poles; dividing by cos(lat) keeps the
  // footprint square in real-world metres rather than in raw degrees.
  const dLng = (radiusM / (EARTH_RADIUS_M * Math.cos(latRad))) * (180 / Math.PI);
  const ring: [number, number][] = [
    [lng - dLng, lat - dLat],
    [lng + dLng, lat - dLat],
    [lng + dLng, lat + dLat],
    [lng - dLng, lat + dLat],
    [lng - dLng, lat - dLat], // GeoJSON polygons must close their own ring
  ];
  return { type: "Polygon", coordinates: [ring] };
}

const PROJECT_FOOTPRINT_DEFAULT_M = 60;
const PROJECT_FOOTPRINT_MIN_M = 20;
const PROJECT_FOOTPRINT_MAX_M = 220;
/** Buildings carry no measured extent at all (unlike projects' `geo_spread_m`,
 * which comes from the underlying Makani building rollup) — one flat size for
 * every building bar. */
export const BUILDING_FOOTPRINT_M = 22;

/**
 * A project's footprint radius from its own measured extent when there is
 * one, clamped to a sane range so a single wildly large `geo_spread_m` (a
 * project whose Makani buildings are scattered across a big master
 * development) doesn't paint a bar the size of a neighbourhood, and a
 * near-zero one doesn't collapse to an unclickable sliver.
 */
export function projectFootprintRadiusM(geoSpreadM: number | string | null | undefined): number {
  const v = toNumberOrNull(geoSpreadM);
  if (v === null || v <= 0) return PROJECT_FOOTPRINT_DEFAULT_M;
  return Math.min(PROJECT_FOOTPRINT_MAX_M, Math.max(PROJECT_FOOTPRINT_MIN_M, v));
}

/** Extra properties injected onto every project/building bar, mirroring
 * `StyledAreaProperties` — `_height` is 0 (never a negative or NaN) exactly
 * when there is no qualifying metric, so "no data" renders as a real, flat
 * absence of a bar rather than a fabricated one. */
export interface StyledPointExtras {
  _metricValue: number | null;
  _sample: number | null;
  _color: string;
  _height: number;
}

export interface PointStylingContext {
  semantics: MapSemantics;
  colorScale: ColorScale | null;
  heightScale: ((v: number) => number) | null;
}

function stylePointExtras(props: MetricProperties, ctx: PointStylingContext): StyledPointExtras {
  const value = metricValue(props, ctx.semantics);
  return {
    _metricValue: value,
    _sample: sampleCount(props, ctx.semantics),
    _color: colorForValue(ctx.colorScale, value),
    _height: value !== null && ctx.heightScale ? ctx.heightScale(value) : 0,
  };
}

export interface StyledProjectFeature extends Omit<ProjectFeature, "properties"> {
  properties: ProjectFeature["properties"] & StyledPointExtras;
}
export interface StyledProjectFootprint {
  type: "Feature";
  id?: number;
  geometry: GeoPolygonGeometry;
  properties: ProjectFeature["properties"] & StyledPointExtras;
}

/**
 * Styles project points two ways from one pass: as dots (their real
 * geometry, for the flat `color`-encoding layer) and as footprint bars
 * (synthesized, for the `height`-encoding layer). Both carry identical
 * `_color`/`_height`/etc — only the geometry and layer differ, driven by
 * `map.encoding`, the same toggle that already governs areas.
 */
export function styleProjectFeatures(
  features: ProjectFeature[],
  ctx: PointStylingContext,
): { dots: StyledProjectFeature[]; footprints: StyledProjectFootprint[] } {
  const dots: StyledProjectFeature[] = [];
  const footprints: StyledProjectFootprint[] = [];
  for (const f of features) {
    const properties = { ...f.properties, ...stylePointExtras(f.properties, ctx) };
    dots.push({ ...f, properties });
    const [lng, lat] = f.geometry.coordinates;
    const radius = projectFootprintRadiusM(f.properties.geo_spread_m);
    footprints.push({ type: "Feature", id: f.id, geometry: pointToFootprint(lng, lat, radius), properties });
  }
  return { dots, footprints };
}

export interface StyledBuildingFeature extends Omit<BuildingFeature, "properties"> {
  properties: BuildingFeature["properties"] & StyledPointExtras;
}
export interface StyledBuildingFootprint {
  type: "Feature";
  id?: number;
  geometry: GeoPolygonGeometry;
  properties: BuildingFeature["properties"] & StyledPointExtras;
}

export function styleBuildingFeatures(
  features: BuildingFeature[],
  ctx: PointStylingContext,
): { dots: StyledBuildingFeature[]; footprints: StyledBuildingFootprint[] } {
  const dots: StyledBuildingFeature[] = [];
  const footprints: StyledBuildingFootprint[] = [];
  for (const f of features) {
    const properties = { ...f.properties, ...stylePointExtras(f.properties, ctx) };
    dots.push({ ...f, properties });
    const [lng, lat] = f.geometry.coordinates;
    footprints.push({
      type: "Feature",
      id: f.id,
      geometry: pointToFootprint(lng, lat, BUILDING_FOOTPRINT_M),
      properties,
    });
  }
  return { dots, footprints };
}

// ------------------------------------------------------------- query params

/** `map.granularity` is plural ("areas"), `EntityKind` (core/queries.ts,
 * shared with the dashboard's picker) is singular ("area") — the one place
 * that mapping happens, so the Selection filter's picker and the geo query
 * scope can never silently disagree on which kind is active. */
export function granularityToEntityKind(granularity: MapGranularity): EntityKind {
  return granularity === "areas" ? "area" : granularity === "projects" ? "project" : "building";
}

/** `selectedIds` only means anything for whichever granularity is currently
 * active — ids picked while browsing projects are meaningless sent as
 * `area_ids`. An empty selection means "show everything" (the Selection
 * picker's only mode — there is no separate filter-mode flag), so this
 * returns nothing at all rather than an empty CSV param, which would ask
 * the API for zero entities instead of "don't filter". */
function selectedIdsParam(map: MapState, paramName: string): Record<string, QueryValue> {
  if (map.selectedIds.length === 0) return {};
  return { [paramName]: map.selectedIds.join(",") };
}

/** Builds `/geo/areas` params from map state. `geo_level` is always
 * `"polygon"`: the API falls back to a centroid automatically when an area
 * has no boundary (confirmed live), which is exactly the honest-degrade
 * behaviour this view needs — no separate `"point"` request required. */
export function buildAreasParams(map: MapState): Record<string, QueryValue> {
  return {
    geo_level: "polygon",
    usage: map.usage ?? undefined,
    month_from: map.monthFrom ?? undefined,
    month_to: map.monthTo ?? undefined,
    min_sample: map.minSample ?? undefined,
    ...(map.granularity === "areas" ? selectedIdsParam(map, "area_ids") : {}),
  };
}

/** `/geo/projects` now carries metrics (Phase 3) the same way `/geo/areas`
 * does, so it takes the same filter set. Unlike areas there is no
 * `geo_level` — a project is always a point. */
export function buildProjectsParams(map: MapState): Record<string, QueryValue> {
  return {
    usage: map.usage ?? undefined,
    month_from: map.monthFrom ?? undefined,
    month_to: map.monthTo ?? undefined,
    min_sample: map.minSample ?? undefined,
    ...(map.granularity === "projects" ? selectedIdsParam(map, "project_ids") : {}),
  };
}

/** `/geo/buildings` is unbounded without a scope — pass the selected area
 * when there is one so the payload stays proportional to what's on screen.
 * `month_from`/`month_to` are deliberately omitted: `mart_building_summary`
 * has no month column to filter on (it's a trailing-12-month rollup), so
 * there is nothing for those two params to do at this grain. A selected
 * building set takes priority over `area_id` scoping — `building_ids` alone
 * is a complete, unambiguous scope, and the API accepts both together
 * anyway, so there's no real conflict either way. */
export function buildBuildingsParams(map: MapState): Record<string, QueryValue> {
  return {
    area_id: map.selectedAreaId ?? undefined,
    usage: map.usage ?? undefined,
    min_sample: map.minSample ?? undefined,
    ...(map.granularity === "buildings" ? selectedIdsParam(map, "building_ids") : {}),
  };
}

// --------------------------------------------------------- camera fitting

export type LngLatBounds = [[number, number], [number, number]];

/**
 * Recursively pulls every `[lng, lat]` pair out of a GeoJSON geometry,
 * regardless of nesting depth — a `Point`'s coordinates are one pair, a
 * `Polygon`'s are wrapped one level (rings), a `MultiPolygon`'s two
 * (polygons of rings). Walking generically rather than switching on `type`
 * is what makes this work for all three without hand-writing three loops,
 * and, incidentally, is completely indifferent to which of those three
 * geometry shapes shows up here — including `pointToFootprint`'s synthesized
 * bars, though callers currently only ever pass the real point geometry.
 */
function collectCoordinates(coordinates: unknown, out: [number, number][]): void {
  if (!Array.isArray(coordinates)) return;
  if (coordinates.length === 2 && typeof coordinates[0] === "number" && typeof coordinates[1] === "number") {
    out.push(coordinates as [number, number]);
    return;
  }
  for (const child of coordinates) collectCoordinates(child, out);
}

/**
 * The bounding box of a set of features, for `map.fitBounds()` — what lets
 * selecting entities on the map zoom to them without the agent (or any
 * caller) doing camera math of its own. `null` for an empty set: there is
 * nothing honest to fit a camera to.
 */
export function boundsForFeatures(features: { geometry: GeoGeometry }[]): LngLatBounds | null {
  const coords: [number, number][] = [];
  for (const f of features) collectCoordinates(f.geometry.coordinates, coords);
  if (coords.length === 0) return null;
  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;
  for (const [lng, lat] of coords) {
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }
  return [
    [minLng, minLat],
    [maxLng, maxLat],
  ];
}

// ------------------------------------------------------------------ layer ids

export const SOURCE_ID = {
  areaPolygons: "dxb-area-polygons",
  areaDots: "dxb-area-dots",
  areaDotFootprints: "dxb-area-dot-footprints",
  projects: "dxb-projects",
  projectFootprints: "dxb-project-footprints",
  buildings: "dxb-buildings",
  buildingFootprints: "dxb-building-footprints",
} as const;

export const LAYER_ID = {
  areaFill: "dxb-area-fill",
  areaExtrusion: "dxb-area-extrusion",
  areaOutline: "dxb-area-outline",
  areaDots: "dxb-area-dots-circle",
  areaDotExtrusion: "dxb-area-dot-extrusion",
  projects: "dxb-projects-circle",
  projectExtrusion: "dxb-project-extrusion",
  buildings: "dxb-buildings-circle",
  buildingExtrusion: "dxb-building-extrusion",
} as const;
