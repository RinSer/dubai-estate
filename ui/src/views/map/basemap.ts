/**
 * Basemap styles, label localization, and the 3D building layer.
 *
 * Kept free of MapLibre and React, like `styling.ts` and for the same reason:
 * jsdom has no WebGL, so anything that touches a real Map cannot be tested at
 * all. Everything here is a pure function over a plain style object.
 *
 * ## Why not raw OSM raster any more
 *
 * The previous basemap was `tile.openstreetmap.org` PNGs. That has three
 * problems this module fixes: it has no dark variant, its labels are baked
 * into the image so they arrive in the local language (Arabic across most of
 * Dubai) with no way to change them, and a raster tile cannot carry building
 * footprints for a 3D view.
 *
 * CARTO's Positron / Dark Matter vector styles are used instead — free, no API
 * key, and deliberately muted so the choropleth's red ramp is the most
 * saturated thing on screen rather than competing with the basemap. Their
 * vector tiles were verified live against Dubai (z12 and z14) before choosing
 * them: they carry `name:en` and `name`, plus a `buildings` source-layer with
 * `height` / `min_height`. Before CARTO's move to Protomaps tiles those were
 * `name_en`, `building` and `render_height`; the code below accepts both.
 *
 * Attribution (CARTO + OpenStreetMap) rides on the TileJSON that the style
 * references, and MapLibre's default AttributionControl surfaces it. It is the
 * condition the tiles are offered under, not a nicety — do not suppress it.
 */

import type { StyleSpecification } from "maplibre-gl";

export const BASEMAP_STYLE_URL = {
  light: "https://basemaps.cartocdn.com/gl/positron-gl-style/style.json",
  dark: "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json",
} as const;

export type BasemapTheme = keyof typeof BASEMAP_STYLE_URL;

/**
 * Prefer an English name, then any Latin transliteration, then whatever the
 * feature actually has.
 *
 * `coalesce` rather than a `case`/`has` chain so a feature with an empty-but-
 * present field still falls through instead of rendering blank.
 */
export const ENGLISH_LABEL_EXPRESSION = [
  "coalesce",
  // CARTO renamed this field when it moved to Protomaps tiles in 2026. Both
  // spellings stay, because the provider can change the tiles without notice.
  ["get", "name:en"],
  ["get", "name_en"],
  ["get", "name:latin"],
  ["get", "name"],
];

/** `{name}`, `{name_en}`, `{name:latin}` … in a legacy token string. */
const NAME_TOKEN = /\{name(_[a-z]+|:[a-z]+)?\}/i;

/**
 * Does this `text-field` value render a *name*?
 *
 * Load-bearing distinction: CARTO's style also uses `text-field` for things
 * that must NOT be localized — `"{housenumber}"` on address points and
 * `["to-string", ["get", "ref"]]` on road shields. Rewriting those to a name
 * would blank out every house number and motorway badge on the map. So this
 * looks for an actual name reference rather than rewriting every symbol layer
 * it finds.
 *
 * Recursive because the reference can be nested arbitrarily: a bare string, a
 * legacy `{stops: [[8, "{name_en}"], [13, "{name}"]]}` zoom function, or a
 * modern expression array containing `["get", "name"]`.
 */
export function referencesName(value: unknown): boolean {
  if (typeof value === "string") return NAME_TOKEN.test(value);
  if (Array.isArray(value)) {
    // ["get", "name..."] — the modern expression form.
    if (value[0] === "get" && typeof value[1] === "string" && /^name([_:].*)?$/i.test(value[1])) {
      return true;
    }
    return value.some(referencesName);
  }
  if (value && typeof value === "object") {
    return Object.values(value as Record<string, unknown>).some(referencesName);
  }
  return false;
}

/**
 * Force English labels across a whole style.
 *
 * Needed because CARTO's own style is only English at low zoom: its layers
 * carry `{"stops": [[8, "{name_en}"], [13, "{name}"]]}`, so labels flip to the
 * local name — Arabic, here — from about z13 up. Verified in the live style
 * JSON, not assumed.
 *
 * Returns a new style; the input is not mutated, so a cached style object can
 * be localized repeatedly without compounding. Idempotent by construction: the
 * replacement expression itself references `name`, so re-running simply
 * rewrites it to the identical value.
 */
export function localizeStyle(style: StyleSpecification): StyleSpecification {
  return {
    ...style,
    layers: (style.layers ?? []).map((layer) => {
      // Narrowed to `symbol` rather than testing every layer for a text-field:
      // LayerSpecification is a discriminated union and only the symbol variant
      // has one at all (a `background` layer's layout is `{visibility?}` and
      // nothing else), so writing text-field onto an arbitrary member does not
      // type-check — and would be meaningless at runtime.
      if (layer.type !== "symbol") return layer;
      const layout = layer.layout as Record<string, unknown> | undefined;
      if (!layout || !referencesName(layout["text-field"])) return layer;
      return {
        ...layer,
        layout: {
          ...layout,
          "text-field": ENGLISH_LABEL_EXPRESSION,
        } as typeof layer.layout,
      };
    }),
  };
}

/** Land and sea in the app's own colours, so the map and its panels are one picture. */
const GROUND = {
  light: { land: "#f6f8f7", sea: "#cde2e6" },
  dark: { land: "#0a1d24", sea: "#0e3c49" },
} as const;

/**
 * Recolour the land and the sea, and nothing else: roads, labels and buildings
 * keep the tuning CARTO gave them. Land cover is dropped rather than tinted,
 * because its green would sit next to the red data scale and compete with it.
 */
export function tintStyle(style: StyleSpecification, theme: BasemapTheme): StyleSpecification {
  const { land, sea } = GROUND[theme];
  return {
    ...style,
    layers: (style.layers ?? []).map((layer) => {
      if (layer.type === "background") {
        return { ...layer, paint: { ...layer.paint, "background-color": land } };
      }
      if (layer.type !== "fill") return layer;
      if (/^water/.test(layer.id)) return { ...layer, paint: { ...layer.paint, "fill-color": sea } };
      if (/^(landcover|landuse|park)/.test(layer.id)) {
        return { ...layer, paint: { ...layer.paint, "fill-color": land } };
      }
      return layer;
    }),
  };
}

/**
 * The id of the style's vector tile source.
 *
 * Read out of the style rather than hardcoded as `"carto"`: the 3D building
 * layer below has to name its source, and hardcoding it would silently produce
 * an invisible layer the day the basemap provider changes — a failure with no
 * error attached to it.
 */
export function vectorSourceId(style: StyleSpecification): string | null {
  for (const [id, source] of Object.entries(style.sources ?? {})) {
    if ((source as { type?: string }).type === "vector") return id;
  }
  return null;
}

/** Real OSM building footprints, extruded. Neutral greys on purpose: these are
 * city *context*, and must never be mistaken for the data bars the map draws on
 * top of them. They cannot carry our metrics — there is no join key between an
 * OSM polygon and `dim_building.id`. */
const BUILDING_3D_PAINT = {
  light: { color: "#d8dcda", opacity: 0.55 },
  dark: { color: "#2a3236", opacity: 0.7 },
} as const;

/**
 * The source-layer that holds building footprints, read from the style for the
 * same reason as the source id: a wrong name draws nothing and reports nothing,
 * which is how the 3D buildings once disappeared.
 */
export function buildingSourceLayer(style: StyleSpecification): string | null {
  for (const layer of style.layers ?? []) {
    const name = "source-layer" in layer ? layer["source-layer"] : undefined;
    if (layer.type === "fill" && name && /^buildings?$/.test(name)) return name;
  }
  return null;
}

export const BUILDING_3D_LAYER_ID = "dxb-basemap-buildings-3d";

/**
 * A `fill-extrusion` over the basemap's own building footprints.
 *
 * `minzoom: 14` because building geometry is only meaningful once you are that
 * close; drawing it city-wide would be an expensive grey smear.
 */
export function buildingExtrusionLayer(style: StyleSpecification, theme: BasemapTheme) {
  const source = vectorSourceId(style);
  const sourceLayer = buildingSourceLayer(style);
  if (!source || !sourceLayer) return null;
  const paint = BUILDING_3D_PAINT[theme];
  return {
    id: BUILDING_3D_LAYER_ID,
    type: "fill-extrusion" as const,
    source,
    "source-layer": sourceLayer,
    minzoom: 14,
    paint: {
      "fill-extrusion-color": paint.color,
      // Fall back to a single storey rather than 0: a building with no height
      // tag would otherwise vanish entirely instead of showing its footprint.
      "fill-extrusion-height": ["coalesce", ["get", "height"], ["get", "render_height"], 8],
      "fill-extrusion-base": ["coalesce", ["get", "min_height"], ["get", "render_min_height"], 0],
      "fill-extrusion-opacity": paint.opacity,
    },
  };
}

/**
 * Fetch a basemap style and localize it in one step.
 *
 * The style has to be fetched by us rather than handed to MapLibre as a URL,
 * because the label rewrite has to happen before MapLibre ever sees it —
 * `setStyle(url)` would render one frame of Arabic first.
 */
export async function loadBasemapStyle(theme: BasemapTheme): Promise<StyleSpecification> {
  const res = await fetch(BASEMAP_STYLE_URL[theme]);
  if (!res.ok) throw new Error(`Basemap style request failed (${res.status})`);
  return tintStyle(localizeStyle((await res.json()) as StyleSpecification), theme);
}
