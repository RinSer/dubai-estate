import { describe, expect, it } from "vitest";
import type { StyleSpecification } from "maplibre-gl";
import {
  BUILDING_3D_LAYER_ID,
  buildingExtrusionLayer,
  ENGLISH_LABEL_EXPRESSION,
  localizeStyle,
  referencesName,
  vectorSourceId,
  tintStyle,
} from "./basemap";

/**
 * A miniature of CARTO's real Positron style — every `text-field` shape that
 * actually appears in it, taken from the live style JSON rather than invented:
 * a bare token, the legacy zoom-stops function that is the whole reason this
 * module exists, a house number, and a road shield.
 */
function fixtureStyle(): StyleSpecification {
  return {
    version: 8,
    sources: {
      carto: { type: "vector", url: "https://example.invalid/tiles.json" },
      shading: { type: "raster", tiles: ["https://example.invalid/{z}/{x}/{y}.png"] },
    },
    layers: [
      { id: "background", type: "background", paint: { "background-color": "#fff" } },
      { id: "water", type: "fill", source: "carto", "source-layer": "water" },
      { id: "building", type: "fill", source: "carto", "source-layer": "building" },
      {
        id: "place-label",
        type: "symbol",
        source: "carto",
        "source-layer": "place",
        layout: { "text-field": "{name}", "text-size": 12 },
      },
      {
        id: "poi-label",
        type: "symbol",
        source: "carto",
        "source-layer": "poi",
        // The real failure mode: English until z13, then the local name.
        layout: { "text-field": { stops: [[8, "{name_en}"], [13, "{name}"]] } },
      },
      {
        id: "housenumber",
        type: "symbol",
        source: "carto",
        "source-layer": "housenumber",
        layout: { "text-field": "{housenumber}" },
      },
      {
        id: "road-shield",
        type: "symbol",
        source: "carto",
        "source-layer": "transportation_name",
        layout: { "text-field": ["to-string", ["get", "ref"]] },
      },
    ],
  } as unknown as StyleSpecification;
}

function layerById(style: StyleSpecification, id: string) {
  return style.layers.find((l) => l.id === id) as { layout?: Record<string, unknown> } | undefined;
}

describe("referencesName", () => {
  it("detects legacy name tokens in every variant", () => {
    expect(referencesName("{name}")).toBe(true);
    expect(referencesName("{name_en}")).toBe(true);
    expect(referencesName("{name:latin}")).toBe(true);
  });

  it("detects a name inside a zoom-stops function", () => {
    expect(referencesName({ stops: [[8, "{name_en}"], [13, "{name}"]] })).toBe(true);
  });

  it("detects a modern get expression", () => {
    expect(referencesName(["coalesce", ["get", "name_en"], ["get", "name"]])).toBe(true);
  });

  it("does NOT treat house numbers or road refs as names", () => {
    // Rewriting these would blank out every house number and motorway badge.
    expect(referencesName("{housenumber}")).toBe(false);
    expect(referencesName(["to-string", ["get", "ref"]])).toBe(false);
    expect(referencesName(undefined)).toBe(false);
  });
});

describe("localizeStyle", () => {
  it("asks for the English name under both spellings the tiles have used", () => {
    expect(ENGLISH_LABEL_EXPRESSION).toContainEqual(["get", "name:en"]);
    expect(ENGLISH_LABEL_EXPRESSION).toContainEqual(["get", "name_en"]);
  });

  it("rewrites name labels to prefer English", () => {
    const out = localizeStyle(fixtureStyle());
    expect(layerById(out, "place-label")?.layout?.["text-field"]).toEqual(
      ENGLISH_LABEL_EXPRESSION,
    );
  });

  it("replaces the zoom-stops function that reverts to the local name at z13", () => {
    const out = localizeStyle(fixtureStyle());
    const field = layerById(out, "poi-label")?.layout?.["text-field"];
    expect(field).toEqual(ENGLISH_LABEL_EXPRESSION);
    expect(JSON.stringify(field)).not.toContain("stops");
  });

  it("leaves non-name text-fields alone", () => {
    const out = localizeStyle(fixtureStyle());
    expect(layerById(out, "housenumber")?.layout?.["text-field"]).toBe("{housenumber}");
    expect(layerById(out, "road-shield")?.layout?.["text-field"]).toEqual([
      "to-string",
      ["get", "ref"],
    ]);
  });

  it("leaves layers without a layout untouched and keeps every layer", () => {
    const input = fixtureStyle();
    const out = localizeStyle(input);
    expect(out.layers).toHaveLength(input.layers.length);
    expect(out.layers.map((l) => l.id)).toEqual(input.layers.map((l) => l.id));
  });

  it("preserves other layout keys rather than replacing the whole object", () => {
    const out = localizeStyle(fixtureStyle());
    expect(layerById(out, "place-label")?.layout?.["text-size"]).toBe(12);
  });

  it("does not mutate the input style", () => {
    const input = fixtureStyle();
    localizeStyle(input);
    expect(layerById(input, "place-label")?.layout?.["text-field"]).toBe("{name}");
  });

  it("is idempotent", () => {
    const once = localizeStyle(fixtureStyle());
    const twice = localizeStyle(once);
    expect(twice.layers).toEqual(once.layers);
  });

  it("survives a style with no layers", () => {
    const empty = { version: 8, sources: {}, layers: [] } as unknown as StyleSpecification;
    expect(localizeStyle(empty).layers).toEqual([]);
  });
});

describe("vectorSourceId", () => {
  it("finds the vector source and ignores raster ones", () => {
    expect(vectorSourceId(fixtureStyle())).toBe("carto");
  });

  it("returns null when there is no vector source", () => {
    const raster = {
      version: 8,
      sources: { s: { type: "raster", tiles: [] } },
      layers: [],
    } as unknown as StyleSpecification;
    expect(vectorSourceId(raster)).toBeNull();
  });
});

describe("buildingExtrusionLayer", () => {
  it("targets the style's own vector source rather than a hardcoded name", () => {
    const layer = buildingExtrusionLayer(fixtureStyle(), "light");
    expect(layer?.source).toBe("carto");
    expect(layer?.id).toBe(BUILDING_3D_LAYER_ID);
    expect(layer?.["source-layer"]).toBe("building");
    expect(layer?.type).toBe("fill-extrusion");
  });

  it("falls back to one storey when a building carries no height", () => {
    const layer = buildingExtrusionLayer(fixtureStyle(), "light");
    expect(layer?.paint["fill-extrusion-height"]).toEqual([
      "coalesce",
      ["get", "height"],
      ["get", "render_height"],
      8,
    ]);
  });

  it("follows the provider's own name for the building layer", () => {
    // CARTO renamed `building` to `buildings` without notice, and a layer that
    // points at a missing name draws nothing and reports nothing.
    const style = fixtureStyle();
    const renamed = {
      ...style,
      layers: style.layers.map((l) => (l.id === "building" ? { ...l, "source-layer": "buildings" } : l)),
    } as StyleSpecification;
    expect(buildingExtrusionLayer(renamed, "light")?.["source-layer"]).toBe("buildings");
    const without = { ...style, layers: style.layers.filter((l) => l.id !== "building") };
    expect(buildingExtrusionLayer(without, "light")).toBeNull();
  });

  it("uses a different neutral per theme", () => {
    const light = buildingExtrusionLayer(fixtureStyle(), "light");
    const dark = buildingExtrusionLayer(fixtureStyle(), "dark");
    expect(light?.paint["fill-extrusion-color"]).not.toBe(dark?.paint["fill-extrusion-color"]);
  });

  it("returns null rather than an invisible layer when there is no vector source", () => {
    const raster = {
      version: 8,
      sources: { s: { type: "raster", tiles: [] } },
      layers: [],
    } as unknown as StyleSpecification;
    expect(buildingExtrusionLayer(raster, "light")).toBeNull();
  });
});

describe("tintStyle", () => {
  const style = {
    version: 8,
    sources: {},
    layers: [
      { id: "background", type: "background", paint: { "background-color": "#fff" } },
      { id: "water", type: "fill", source: "carto", paint: { "fill-color": "#d4dadc" } },
      { id: "landuse_residential", type: "fill", source: "carto", paint: { "fill-color": "#eee" } },
      { id: "building", type: "fill", source: "carto", paint: { "fill-color": "#dfdfdf" } },
      { id: "rail", type: "line", source: "carto", paint: { "line-color": "#111" } },
    ],
  } as unknown as StyleSpecification;
  const paint = (s: StyleSpecification, i: number) => s.layers[i].paint as Record<string, unknown>;

  it("recolours land and sea per theme and leaves everything else alone", () => {
    const light = tintStyle(style, "light");
    const dark = tintStyle(style, "dark");
    expect(paint(light, 1)["fill-color"]).not.toBe("#d4dadc");
    expect(paint(light, 1)["fill-color"]).not.toBe(paint(dark, 1)["fill-color"]);
    expect(paint(light, 2)["fill-color"]).toBe(paint(light, 0)["background-color"]);
    expect(light.layers.slice(3)).toEqual(style.layers.slice(3));
  });
});
