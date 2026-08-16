/**
 * Shapes returned by `/geo/areas`, `/geo/projects`, `/geo/buildings`.
 *
 * Hand-rolled rather than pulled from `api-types.ts`: those three operations
 * have `schema: {}` in the live openapi.json (the router returns a plain
 * dict, not a Pydantic response model), so the generator emits nothing
 * useful for them. These types are written against the actual response
 * bodies (verified live against the running stack), not guessed.
 *
 * Numeric metric fields are typed `number | string | null | undefined` on
 * purpose: the live `/geo/areas` response currently serialises them as JSON
 * numbers (the repository does `float(...)` before returning), unlike most
 * of the rest of this API which sends Postgres NUMERIC as a string. Typing
 * for both and coercing with `toNumberOrNull` (styling.ts) means this view
 * doesn't silently break the day that endpoint's serialisation changes to
 * match the others.
 */

export interface GeoPointGeometry {
  type: "Point";
  coordinates: [number, number];
}

export interface GeoPolygonGeometry {
  type: "Polygon" | "MultiPolygon";
  // Nested coordinate arrays, depth depends on Polygon vs MultiPolygon — not
  // worth modelling precisely, MapLibre consumes it as-is.
  coordinates: unknown;
}

export type GeoGeometry = GeoPointGeometry | GeoPolygonGeometry;

/**
 * `/geo/areas` feature properties.
 *
 * The metric fields are present as a group or absent as a group: an area
 * with no qualifying mart row for the current filters has none of
 * `metric_month`/`usage`/`sale_median_price_m2`/etc. at all, rather than
 * having them set to `null`. Confirmed live — see MapView's report.
 */
export interface AreaProperties {
  area_id: number;
  name_en: string;
  dld_area_code: string | null;
  zone_name: string | null;
  /** The load-bearing honesty flag: false means this feature's geometry is a
   * centroid fallback, not a real boundary. */
  has_boundary: boolean;
  metric_month?: string;
  usage?: string | null;
  sale_median_price_m2?: number | string | null;
  sale_cnt?: number | string | null;
  rent_median_annual_m2?: number | string | null;
  rent_cnt?: number | string | null;
  gross_yield_pct?: number | string | null;
}

export interface AreaFeature {
  type: "Feature";
  id?: number;
  geometry: GeoGeometry;
  properties: AreaProperties;
}

export interface AreaFeatureCollection {
  type: "FeatureCollection";
  features: AreaFeature[];
  applied?: Record<string, unknown>;
}

/**
 * `/geo/projects` feature properties.
 *
 * The metric group (`metric_month` through `gross_yield_pct`) rides under the
 * exact same keys `/geo/areas` uses — the API's own doc comment on
 * `_latest_project_metrics` says so explicitly — so `metricValue`/
 * `sampleCount` in styling.ts work on a project's properties unchanged. Same
 * present-as-a-group-or-absent rule as areas: no qualifying mart row means
 * none of these keys exist, not that they're `null`.
 */
export interface ProjectProperties {
  project_id: number;
  name_en: string;
  area_id: number | null;
  status: string | null;
  /** The load-bearing honesty flag, one level down from areas: 'area_centroid'
   * means this point is the coarse fallback every project in the area shares,
   * not a real building-level fix. Surfaced as a warning, never a different
   * mark — see MapView's hover popup and DetailPanel. */
  geo_match_method: string | null;
  is_precise: boolean;
  geo_building_count: number | null;
  geo_spread_m: number | string | null;
  metric_month?: string;
  usage?: string | null;
  sale_median_price_m2?: number | string | null;
  sale_cnt?: number | string | null;
  rent_median_annual_m2?: number | string | null;
  rent_cnt?: number | string | null;
  gross_yield_pct?: number | string | null;
}

export interface ProjectFeature {
  type: "Feature";
  id?: number;
  geometry: GeoPointGeometry;
  properties: ProjectProperties;
}

export interface ProjectFeatureCollection {
  type: "FeatureCollection";
  features: ProjectFeature[];
}

/**
 * `/geo/buildings` feature properties.
 *
 * SALES-ONLY, PERMANENTLY: no rent contract carries a building id, so
 * `rent_median_annual_m2` / `rent_cnt` / `gross_yield_pct` are not just
 * optional here — they never exist on a building feature at all (the API's
 * `buildings_geojson` docstring explains why absence, not null, is the
 * honest signal). Deliberately not declared on this interface, so any code
 * path that tries to read them from a building is a type error, not a
 * silent `undefined`. There is also no `metric_month`: `mart_building_summary`
 * has no month column (it is a trailing-12-month rollup), so there is no
 * "as of" date to show, only `sample_tier`.
 */
export interface BuildingProperties {
  building_id: number;
  name_en: string;
  area_id: number | null;
  project_id: number | null;
  floors: number | null;
  rooms: number | null;
  /** Always true — only Makani-validated buildings have a location at all,
   * so a building feature never needs the approximate-location warning
   * projects and areas do. */
  is_precise: boolean;
  usage?: string | null;
  sale_median_price_m2?: number | string | null;
  sale_cnt?: number | string | null;
  sample_tier?: "strong" | "thin" | "insufficient";
}

export interface BuildingFeature {
  type: "Feature";
  id?: number;
  geometry: GeoPointGeometry;
  properties: BuildingProperties;
}

export interface BuildingFeatureCollection {
  type: "FeatureCollection";
  features: BuildingFeature[];
}
