import { describe, expect, it } from "vitest";
import { defaultViewState } from "../../core/viewstate";
import type { AreaFeature, AreaFeatureCollection, BuildingFeature, ProjectFeature } from "./types";
import {
  areaDotFootprints,
  AREA_FOOTPRINT_M,
  boundsForFeatures,
  BUILDING_FOOTPRINT_M,
  buildAreasParams,
  buildBuildingsParams,
  buildColorScale,
  buildHeightScale,
  buildProjectsParams,
  collectMetricValues,
  colorForValue,
  DOT_RADIUS_FLAT,
  granularityToEntityKind,
  legendStops,
  metricValue,
  METRIC_BY_SEMANTICS,
  NO_DATA_COLOR,
  partitionAreaFeatures,
  pointToFootprint,
  projectFootprintRadiusM,
  RED_RAMP,
  sampleCount,
  styleAreaFeatures,
  styleBuildingFeatures,
  styleProjectFeatures,
  toNumberOrNull,
} from "./styling";

// Shapes below mirror what `/geo/areas?min_sample=1` actually returns
// (verified against the running stack, not guessed) — see MapView's report.

function areaFeature(overrides: Partial<AreaFeature["properties"]> = {}, boundary = true): AreaFeature {
  return {
    type: "Feature",
    id: overrides.area_id ?? 1,
    geometry: boundary
      ? { type: "Polygon", coordinates: [] }
      : { type: "Point", coordinates: [55.3, 25.1] },
    properties: {
      area_id: 1,
      name_en: "AL FURJAN",
      dld_area_code: "C-4",
      zone_name: null,
      has_boundary: boundary,
      ...overrides,
    },
  };
}

describe("toNumberOrNull", () => {
  it("coerces a numeric string (the format most of this API actually uses)", () => {
    expect(toNumberOrNull("15613.70")).toBe(15613.7);
  });
  it("passes a real number through unchanged (what /geo/areas sends live)", () => {
    expect(toNumberOrNull(15633.8)).toBe(15633.8);
  });
  it("treats null, undefined and '' as absence", () => {
    expect(toNumberOrNull(null)).toBeNull();
    expect(toNumberOrNull(undefined)).toBeNull();
    expect(toNumberOrNull("")).toBeNull();
  });
  it("preserves a real zero rather than collapsing it to null", () => {
    expect(toNumberOrNull(0)).toBe(0);
    expect(toNumberOrNull("0")).toBe(0);
  });
  it("rejects garbage instead of returning NaN", () => {
    expect(toNumberOrNull("not-a-number")).toBeNull();
  });
});

describe("metric selection per semantics", () => {
  const props = {
    area_id: 1,
    name_en: "X",
    dld_area_code: null,
    zone_name: null,
    has_boundary: true,
    sale_median_price_m2: "15613.70",
    rent_median_annual_m2: "1033.26",
    gross_yield_pct: "6.61",
    sale_cnt: "20",
    rent_cnt: "105",
  };

  it("sales picks sale_median_price_m2", () => {
    expect(METRIC_BY_SEMANTICS.sales.field).toBe("sale_median_price_m2");
    expect(metricValue(props, "sales")).toBe(15613.7);
  });
  it("rents picks rent_median_annual_m2", () => {
    expect(METRIC_BY_SEMANTICS.rents.field).toBe("rent_median_annual_m2");
    expect(metricValue(props, "rents")).toBe(1033.26);
  });
  it("yield picks gross_yield_pct", () => {
    expect(METRIC_BY_SEMANTICS.yield.field).toBe("gross_yield_pct");
    expect(metricValue(props, "yield")).toBe(6.61);
  });
  it("sampleCount follows the same per-semantics field mapping", () => {
    expect(sampleCount(props, "sales")).toBe(20);
    expect(sampleCount(props, "rents")).toBe(105);
  });
  it("a feature missing the field entirely (no qualifying mart row) yields null, not 0", () => {
    expect(metricValue(areaFeature({ area_id: 2, name_en: "Y" }).properties, "sales")).toBeNull();
  });
});

describe("partitionAreaFeatures — the honesty split", () => {
  it("routes has_boundary:true to polygons and has_boundary:false to dots", () => {
    const fc: AreaFeatureCollection = {
      type: "FeatureCollection",
      features: [areaFeature({ area_id: 1 }, true), areaFeature({ area_id: 2 }, false)],
    };
    const { polygons, dots } = partitionAreaFeatures(fc);
    expect(polygons.map((f) => f.properties.area_id)).toEqual([1]);
    expect(dots.map((f) => f.properties.area_id)).toEqual([2]);
  });

  it("never drops a feature and never puts a boundary-less one in the polygon bucket", () => {
    const fc: AreaFeatureCollection = {
      type: "FeatureCollection",
      features: [
        areaFeature({ area_id: 1 }, true),
        areaFeature({ area_id: 2 }, false),
        areaFeature({ area_id: 3 }, false),
        areaFeature({ area_id: 4 }, true),
      ],
    };
    const { polygons, dots } = partitionAreaFeatures(fc);
    expect(polygons).toHaveLength(2);
    expect(dots).toHaveLength(2);
    expect(polygons.every((f) => f.properties.has_boundary)).toBe(true);
    expect(dots.every((f) => !f.properties.has_boundary)).toBe(true);
    // every input id is accounted for somewhere
    const seen = [...polygons, ...dots].map((f) => f.properties.area_id).sort();
    expect(seen).toEqual([1, 2, 3, 4]);
  });

  it("handles an empty or missing collection without throwing", () => {
    expect(partitionAreaFeatures(undefined)).toEqual({ polygons: [], dots: [] });
    expect(partitionAreaFeatures({ type: "FeatureCollection", features: [] })).toEqual({
      polygons: [],
      dots: [],
    });
  });
});

describe("colour scale domain", () => {
  it("is built only from present, coercible values — strings and numbers mixed", () => {
    const features = [
      areaFeature({ area_id: 1, sale_median_price_m2: "10000" }),
      areaFeature({ area_id: 2, sale_median_price_m2: 20000 }),
      areaFeature({ area_id: 3 }), // no metric at all
    ];
    const values = collectMetricValues(features, "sales");
    expect(values.sort((a, b) => a - b)).toEqual([10000, 20000]);
  });

  it("a mostly-string payload does not collapse the domain to NaN", () => {
    // This is the exact bug the coercion exists to prevent: formatting a raw
    // string with a scale built on garbage silently paints everything one
    // colour.
    const features = [
      areaFeature({ area_id: 1, sale_median_price_m2: "511.03" }),
      areaFeature({ area_id: 2, sale_median_price_m2: "102727.97" }),
    ];
    const scale = buildColorScale(collectMetricValues(features, "sales"));
    expect(scale).not.toBeNull();
    expect(scale!.domain().every((n) => Number.isFinite(n))).toBe(true);
  });

  it("returns null when nothing in view has a value", () => {
    expect(buildColorScale([])).toBeNull();
  });

  it("legend stops are the real data-derived bounds, using every ramp colour", () => {
    const scale = buildColorScale([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const stops = legendStops(scale!);
    expect(stops).toHaveLength(RED_RAMP.length);
    expect(stops.map((s) => s.color)).toEqual(RED_RAMP);
    expect(stops[0].from).toBeLessThanOrEqual(stops[0].to);
  });
});

describe("colorForValue — no-data vs. zero", () => {
  it("a real zero (gross_yield_pct legitimately hits 0 live) gets a ramp colour, not the no-data grey", () => {
    const scale = buildColorScale([0, 5, 10, 15, 20]);
    const color = colorForValue(scale, 0);
    expect(color).not.toBe(NO_DATA_COLOR);
    expect(RED_RAMP).toContain(color);
  });

  it("a missing value (null) always renders as the no-data sentinel, never a ramp colour", () => {
    const scale = buildColorScale([0, 5, 10, 15, 20]);
    expect(colorForValue(scale, null)).toBe(NO_DATA_COLOR);
  });

  it("with no scale at all (nothing in view qualifies), everything is no-data", () => {
    expect(colorForValue(null, 5)).toBe(NO_DATA_COLOR);
  });
});

describe("styleAreaFeatures", () => {
  it("distinguishes a no-metric feature from a zero-metric feature in the injected properties", () => {
    const scale = buildColorScale([0, 10, 20]);
    const heightScale = buildHeightScale([0, 10, 20]);
    const ctx = { semantics: "yield" as const, encoding: "color" as const, colorScale: scale, heightScale };

    const zero = styleAreaFeatures([areaFeature({ area_id: 1, gross_yield_pct: 0 })], ctx)[0];
    const missing = styleAreaFeatures([areaFeature({ area_id: 2 })], ctx)[0];

    expect(zero.properties._metricValue).toBe(0);
    expect(missing.properties._metricValue).toBeNull();
    expect(zero.properties._color).not.toBe(NO_DATA_COLOR);
    expect(missing.properties._color).toBe(NO_DATA_COLOR);
  });

  it("only extrudes by value in height encoding — color encoding never gets a height", () => {
    const heightScale = buildHeightScale([5, 10]);
    const colorCtx = {
      semantics: "sales" as const,
      encoding: "color" as const,
      colorScale: buildColorScale([5, 10]),
      heightScale,
    };
    const styled = styleAreaFeatures([areaFeature({ area_id: 1, sale_median_price_m2: 10 })], colorCtx)[0];
    expect(styled.properties._height).toBe(0);
  });

  it("the dot radius is always flat, regardless of encoding — a boundary-less area gets a real extruded bar in height mode (areaDotFootprints) instead of a sized circle", () => {
    const heightScale = buildHeightScale([5, 10]);
    const heightCtx = {
      semantics: "sales" as const,
      encoding: "height" as const,
      colorScale: buildColorScale([5, 10]),
      heightScale,
    };
    const styled = styleAreaFeatures([areaFeature({ area_id: 1, sale_median_price_m2: 10 }, false)], heightCtx)[0];
    expect(styled.properties._radius).toBe(DOT_RADIUS_FLAT);
    expect(styled.properties._height).toBeGreaterThan(0);
  });
});

describe("areaDotFootprints — extruded bars for boundary-less areas in height encoding", () => {
  it("synthesizes a footprint polygon around each dot's centroid, carrying the same styled properties", () => {
    const heightScale = buildHeightScale([10]);
    const ctx = {
      semantics: "sales" as const,
      encoding: "height" as const,
      colorScale: buildColorScale([10]),
      heightScale,
    };
    const dots = styleAreaFeatures(
      [areaFeature({ area_id: 5, sale_median_price_m2: 10 }, false)],
      ctx,
    );
    const [footprint] = areaDotFootprints(dots);

    expect(footprint.geometry.type).toBe("Polygon");
    expect(footprint.properties._height).toBe(dots[0].properties._height);
    expect(footprint.properties._color).toBe(dots[0].properties._color);

    // Matches pointToFootprint's own contract at the area radius constant.
    const [lng, lat] = dots[0].geometry.coordinates as [number, number];
    expect(footprint.geometry).toEqual(pointToFootprint(lng, lat, AREA_FOOTPRINT_M));
  });

  it("returns one footprint per dot, none invented or dropped", () => {
    const ctx = {
      semantics: "sales" as const,
      encoding: "height" as const,
      colorScale: null,
      heightScale: null,
    };
    const dots = styleAreaFeatures(
      [areaFeature({ area_id: 1 }, false), areaFeature({ area_id: 2 }, false)],
      ctx,
    );
    expect(areaDotFootprints(dots)).toHaveLength(2);
  });
});

describe("query param building", () => {
  it("builds /geo/areas params from map state, dropping nulls", () => {
    // minSample's own default is 0 now (not null — "show everything" is the
    // default), so this test overrides it back to null explicitly: its point
    // is "a null field drops out of the params," which is a claim about
    // null-handling, not about what minSample's default happens to be.
    const map = { ...defaultViewState().map, usage: null, minSample: null };
    expect(buildAreasParams(map)).toEqual({
      geo_level: "polygon",
      usage: undefined,
      month_from: undefined,
      month_to: undefined,
      min_sample: undefined,
    });
  });

  it("defaults minSample to 0 — show everything, not a conservative floor", () => {
    const map = defaultViewState().map;
    expect(map.minSample).toBe(0);
    expect(buildAreasParams(map).min_sample).toBe(0);
  });

  it("carries usage/month/min_sample through when set", () => {
    const map = {
      ...defaultViewState().map,
      usage: "Residential",
      monthFrom: "2025-01-01",
      monthTo: "2025-06-01",
      minSample: 5,
    };
    expect(buildAreasParams(map)).toEqual({
      geo_level: "polygon",
      usage: "Residential",
      month_from: "2025-01-01",
      month_to: "2025-06-01",
      min_sample: 5,
    });
  });

  it("scopes /geo/buildings to the selected area when there is one", () => {
    // minSample overridden to null here too — this test is about area_id
    // scoping, not about minSample's default.
    const map = { ...defaultViewState().map, selectedAreaId: 299, usage: null, minSample: null };
    expect(buildBuildingsParams(map)).toEqual({ area_id: 299 });
  });

  it("omits area_id when nothing is selected, so the request falls back to all buildings", () => {
    const map = { ...defaultViewState().map, usage: null, minSample: null };
    expect(buildBuildingsParams(map)).toEqual({ area_id: undefined });
  });

  it("builds /geo/projects params the same way areas does, minus geo_level", () => {
    const map = {
      ...defaultViewState().map,
      usage: "Residential",
      monthFrom: "2025-01-01",
      monthTo: "2025-06-01",
      minSample: 5,
    };
    expect(buildProjectsParams(map)).toEqual({
      usage: "Residential",
      month_from: "2025-01-01",
      month_to: "2025-06-01",
      min_sample: 5,
    });
  });

  it("carries usage/min_sample through to /geo/buildings, alongside area_id", () => {
    const map = { ...defaultViewState().map, selectedAreaId: 299, usage: "Residential", minSample: 5 };
    expect(buildBuildingsParams(map)).toEqual({ area_id: 299, usage: "Residential", min_sample: 5 });
  });
});

describe("granularityToEntityKind", () => {
  it("maps the plural granularity to the singular entity kind the picker/search API use", () => {
    expect(granularityToEntityKind("areas")).toBe("area");
    expect(granularityToEntityKind("projects")).toBe("project");
    expect(granularityToEntityKind("buildings")).toBe("building");
  });
});

describe("Selection — ids only reach the endpoint matching the current granularity", () => {
  it("sends area_ids when granularity is areas and something is selected", () => {
    const map = {
      ...defaultViewState().map,
      granularity: "areas" as const,
      selectedIds: [299, 322],
    };
    expect(buildAreasParams(map).area_ids).toBe("299,322");
  });

  it("does NOT send area_ids with an empty selection — empty means show everything, the only mode there is", () => {
    const map = {
      ...defaultViewState().map,
      granularity: "areas" as const,
      selectedIds: [] as number[],
    };
    expect(buildAreasParams(map).area_ids).toBeUndefined();
  });

  it("does NOT send area_ids when the selection belongs to a different granularity", () => {
    // The exact bug Controls.tsx's granularity-switch handler guards against:
    // ids picked while browsing projects must never leak into an areas request.
    const map = {
      ...defaultViewState().map,
      granularity: "projects" as const,
      selectedIds: [299],
    };
    expect(buildAreasParams(map).area_ids).toBeUndefined();
    expect(buildProjectsParams(map).project_ids).toBe("299");
  });

  it("sends building_ids only when granularity is buildings", () => {
    const map = {
      ...defaultViewState().map,
      granularity: "buildings" as const,
      selectedIds: [10, 20, 30],
    };
    expect(buildBuildingsParams(map).building_ids).toBe("10,20,30");
  });

  it("sends nothing extra when the selection is empty — never an empty CSV param", () => {
    const map = {
      ...defaultViewState().map,
      granularity: "projects" as const,
      selectedIds: [] as number[],
    };
    // An empty string param would ask the API for zero entities, not
    // "don't filter" — toQueryString would even drop "" itself, but the key
    // must not be present with any value at all.
    expect(buildProjectsParams(map).project_ids).toBeUndefined();
  });
});

describe("boundsForFeatures — camera fitting for the copilot's 'zoom to X' and the Selection picker", () => {
  it("returns null for an empty feature set rather than a fabricated box", () => {
    expect(boundsForFeatures([])).toBeNull();
  });

  it("computes a tight box around Point features", () => {
    const bounds = boundsForFeatures([
      { geometry: { type: "Point", coordinates: [55.1, 25.0] } },
      { geometry: { type: "Point", coordinates: [55.3, 25.2] } },
    ]);
    expect(bounds).toEqual([
      [55.1, 25.0],
      [55.3, 25.2],
    ]);
  });

  it("a single point produces a zero-area box, not an error", () => {
    const bounds = boundsForFeatures([{ geometry: { type: "Point", coordinates: [55.2, 25.1] } }]);
    expect(bounds).toEqual([
      [55.2, 25.1],
      [55.2, 25.1],
    ]);
  });

  it("walks Polygon geometry (nested one level deeper than Point)", () => {
    const bounds = boundsForFeatures([
      {
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [55.0, 25.0],
              [55.5, 25.0],
              [55.5, 25.5],
              [55.0, 25.5],
              [55.0, 25.0],
            ],
          ],
        },
      },
    ]);
    expect(bounds).toEqual([
      [55.0, 25.0],
      [55.5, 25.5],
    ]);
  });

  it("mixes Point and Polygon features in one call — areas and area-less dots together", () => {
    const bounds = boundsForFeatures([
      { geometry: { type: "Point", coordinates: [55.6, 25.6] } },
      {
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [55.0, 25.0],
              [55.2, 25.0],
              [55.2, 25.2],
              [55.0, 25.2],
              [55.0, 25.0],
            ],
          ],
        },
      },
    ]);
    expect(bounds).toEqual([
      [55.0, 25.0],
      [55.6, 25.6],
    ]);
  });
});

// Shapes below mirror /geo/projects and /geo/buildings after Phase 3 (metrics
// joined in) — same property-group-or-absent contract as areas.

function projectFeature(overrides: Partial<ProjectFeature["properties"]> = {}): ProjectFeature {
  return {
    type: "Feature",
    id: overrides.project_id ?? 1,
    geometry: { type: "Point", coordinates: [55.14, 25.08] },
    properties: {
      project_id: 1,
      name_en: "MARINA HEIGHTS",
      area_id: 299,
      status: "Completed",
      geo_match_method: "building_centroid",
      is_precise: true,
      geo_building_count: 3,
      geo_spread_m: null,
      ...overrides,
    },
  };
}

function buildingFeature(overrides: Partial<BuildingFeature["properties"]> = {}): BuildingFeature {
  return {
    type: "Feature",
    id: overrides.building_id ?? 1,
    geometry: { type: "Point", coordinates: [55.14, 25.08] },
    properties: {
      building_id: 1,
      name_en: "SEAPOINT TOWER 1",
      area_id: 299,
      project_id: 1,
      floors: 40,
      rooms: null,
      is_precise: true,
      ...overrides,
    },
  };
}

/** `GeoPolygonGeometry.coordinates` is typed `unknown` on purpose (types.ts:
 * depth varies between Polygon/MultiPolygon, and MapLibre consumes it as-is)
 * — this is the one cast site the tests below share, rather than repeating
 * an inline cast at every call. */
function outerRing(geom: { coordinates: unknown }): [number, number][] {
  return (geom.coordinates as [number, number][][])[0];
}

describe("pointToFootprint — synthesized bar geometry for point-only data", () => {
  it("returns a closed 4-corner ring centered on the point", () => {
    const geom = pointToFootprint(55.14, 25.08, 60);
    expect(geom.type).toBe("Polygon");
    const ring = outerRing(geom);
    expect(ring).toHaveLength(5); // 4 corners + the closing point
    expect(ring[0]).toEqual(ring[4]); // GeoJSON polygons must close their ring
  });

  it("every corner is equidistant in longitude/latitude from the center", () => {
    const [lng, lat] = [55.14, 25.08];
    const ring = outerRing(pointToFootprint(lng, lat, 60));
    const lngs = new Set(ring.slice(0, 4).map(([x]) => x));
    const lats = new Set(ring.slice(0, 4).map(([, y]) => y));
    expect(lngs.size).toBe(2); // lng-dLng, lng+dLng
    expect(lats.size).toBe(2); // lat-dLat, lat+dLat
    for (const x of lngs) expect(Math.abs(x - lng)).toBeGreaterThan(0);
    for (const y of lats) expect(Math.abs(y - lat)).toBeGreaterThan(0);
  });

  it("a larger radius produces a larger footprint", () => {
    const small = outerRing(pointToFootprint(55.14, 25.08, 20));
    const large = outerRing(pointToFootprint(55.14, 25.08, 200));
    const spreadOf = (ring: [number, number][]) => Math.abs(ring[0][0] - ring[1][0]);
    expect(spreadOf(large)).toBeGreaterThan(spreadOf(small));
  });

  it("widens in longitude at higher latitude to stay square in real metres", () => {
    // Longitude degrees shrink toward the poles; without the cos(lat)
    // correction a fixed-metre footprint would look visibly non-square
    // (too narrow east-west) this far from the equator.
    const nearEquator = outerRing(pointToFootprint(55.14, 1, 100));
    const dubai = outerRing(pointToFootprint(55.14, 25.08, 100));
    const dLng = (ring: [number, number][]) => Math.abs(ring[1][0] - ring[0][0]);
    expect(dLng(dubai)).toBeGreaterThan(dLng(nearEquator));
  });
});

describe("projectFootprintRadiusM — data-driven where we have it", () => {
  it("uses geo_spread_m when present and in range", () => {
    expect(projectFootprintRadiusM(80)).toBe(80);
    expect(projectFootprintRadiusM("80")).toBe(80); // API can send NUMERIC as a string
  });

  it("falls back to the default when geo_spread_m is absent", () => {
    expect(projectFootprintRadiusM(null)).toBeGreaterThan(0);
    expect(projectFootprintRadiusM(undefined)).toBeGreaterThan(0);
  });

  it("clamps an implausibly large spread rather than drawing a bar the size of a neighbourhood", () => {
    const clamped = projectFootprintRadiusM(50_000);
    expect(clamped).toBeLessThan(50_000);
    expect(clamped).toBeGreaterThan(0);
  });

  it("clamps a near-zero spread rather than an unclickable sliver", () => {
    expect(projectFootprintRadiusM(0.001)).toBeGreaterThan(1);
  });
});

describe("styleProjectFeatures — dots and footprint bars from one pass", () => {
  it("produces one dot (real Point geometry) and one footprint (synthesized Polygon) per feature", () => {
    const { dots, footprints } = styleProjectFeatures([projectFeature()], {
      semantics: "sales",
      colorScale: null,
      heightScale: null,
    });
    expect(dots).toHaveLength(1);
    expect(footprints).toHaveLength(1);
    expect(dots[0].geometry.type).toBe("Point");
    expect(footprints[0].geometry.type).toBe("Polygon");
  });

  it("both representations carry identical styled properties", () => {
    const { dots, footprints } = styleProjectFeatures(
      [projectFeature({ sale_median_price_m2: 12000, sale_cnt: 30 })],
      { semantics: "sales", colorScale: buildColorScale([12000]), heightScale: buildHeightScale([12000]) },
    );
    expect(dots[0].properties._color).toBe(footprints[0].properties._color);
    expect(dots[0].properties._height).toBe(footprints[0].properties._height);
    expect(dots[0].properties._metricValue).toBe(12000);
  });

  it("a coarse (area_centroid) project still gets a full-height bar — never a different mark", () => {
    // The explicit design choice this guards: precision is a tooltip/detail
    // warning, not a visually degraded shape. A ~25% of live project points
    // are area_centroid, too common to render as visibly broken.
    const { footprints } = styleProjectFeatures(
      [projectFeature({ geo_match_method: "area_centroid", is_precise: false, sale_median_price_m2: 9000 })],
      { semantics: "sales", colorScale: buildColorScale([9000]), heightScale: buildHeightScale([9000]) },
    );
    expect(footprints[0].properties._height).toBeGreaterThan(0);
    expect(footprints[0].properties.is_precise).toBe(false); // preserved for the tooltip/DetailPanel
  });

  it("no qualifying metric means zero height, not a fabricated one", () => {
    const { footprints } = styleProjectFeatures([projectFeature()], {
      semantics: "sales",
      colorScale: null,
      heightScale: null,
    });
    expect(footprints[0].properties._height).toBe(0);
    expect(footprints[0].properties._color).toBe(NO_DATA_COLOR);
  });
});

describe("styleBuildingFeatures — same two-geometry styling, fixed footprint size", () => {
  it("every building gets the same flat footprint radius (no geo_spread_m at this grain)", () => {
    const { footprints } = styleBuildingFeatures(
      [buildingFeature({ building_id: 1 }), buildingFeature({ building_id: 2 })],
      { semantics: "sales", colorScale: null, heightScale: null },
    );
    const spreadOf = (ring: [number, number][]) => Math.abs(ring[1][0] - ring[0][0]);
    const expectedRing = outerRing(pointToFootprint(55.14, 25.08, BUILDING_FOOTPRINT_M));
    expect(spreadOf(outerRing(footprints[0].geometry))).toBe(spreadOf(outerRing(footprints[1].geometry)));
    expect(spreadOf(outerRing(footprints[0].geometry))).toBe(spreadOf(expectedRing));
  });

  it("asking for rents/yield on a building — which never carries those keys — reads as no data, not an error", () => {
    const { dots } = styleBuildingFeatures(
      [buildingFeature({ sale_median_price_m2: 15000, sale_cnt: 8 })],
      { semantics: "rents", colorScale: null, heightScale: null },
    );
    expect(dots[0].properties._metricValue).toBeNull();
  });
});
