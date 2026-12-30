/**
 * MapView smoke + integration tests.
 *
 * jsdom has no WebGL, so a real MapLibre map cannot be constructed here — the
 * `maplibre-gl` module is mocked with a minimal fake that records what
 * MapView does to it (sources added, layers added, data pushed, layout
 * properties toggled) without ever touching a canvas. That is deliberately
 * the boundary: styling.test.ts covers the actual colour/shape/data logic,
 * this file covers that MapView wires that logic to the map API correctly —
 * clicks dispatch, controls dispatch, data flows into the right source.
 */

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultViewState } from "../../core/viewstate";
import { useStore } from "../../core/store";

// ---- fake maplibre-gl ------------------------------------------------
//
// `vi.mock` factories are hoisted above every import, so the class they
// return has to be built inside `vi.hoisted` — anything referencing a
// normal top-level `class FakeMap {}` here would hit the temporal dead zone
// before the factory ever runs.

const { FakeMap, FakeGeoJSONSource, FakePopup } = vi.hoisted(() => {
  interface FakeLayer {
    id: string;
    type: string;
    layout?: Record<string, unknown>;
    minzoom?: number;
    maxzoom?: number;
  }

  /** Records what MapView's hover tooltip would have shown, without any real
   * DOM popup positioning — MapView builds the content via document.createElement
   * (jsdom supports that fine), this just captures the calls made on it. */
  class FakePopup {
    static instances: FakePopup[] = [];
    html = "";
    addedTo: unknown = null;
    removed = false;
    constructor(_opts?: unknown) {
      FakePopup.instances.push(this);
    }
    setLngLat() {
      return this;
    }
    setHTML(html: string) {
      this.html = html;
      return this;
    }
    addTo(map: unknown) {
      this.addedTo = map;
      this.removed = false;
      return this;
    }
    remove() {
      this.removed = true;
      return this;
    }
  }

  class FakeGeoJSONSource {
    data: unknown;
    setData(d: unknown) {
      this.data = d;
    }
  }

  /** Registered event handlers, exposed for tests to fire manually —
   * MapLibre itself is the thing under mock, its event loop doesn't run in
   * jsdom. */
  class FakeMap {
    static instances: FakeMap[] = [];
    handlers: Record<string, Array<(e?: unknown) => void>> = {};
    layerHandlers: Record<string, Record<string, Array<(e?: unknown) => void>>> = {};
    sources: Record<string, FakeGeoJSONSource> = {};
    layers: Record<string, FakeLayer> = {};
    removed = false;
    center = { lng: 0, lat: 0 };
    zoom = 9.4;
    pitch = 0;
    bearing = 0;
    jumpToCalls: unknown[] = [];
    onceHandlers: Record<string, Array<(e?: unknown) => void>> = {};
    style: unknown = { version: 8, sources: {}, layers: [] };
    setStyleCalls: unknown[] = [];

    constructor(_opts: unknown) {
      FakeMap.instances.push(this);
    }

    on(type: string, a: string | ((e?: unknown) => void), b?: (e?: unknown) => void) {
      if (typeof a === "string") {
        (this.layerHandlers[a] ??= {});
        (this.layerHandlers[a][type] ??= []).push(b!);
      } else {
        (this.handlers[type] ??= []).push(a);
      }
      return this;
    }

    once(type: string, fn: (e?: unknown) => void) {
      (this.onceHandlers[type] ??= []).push(fn);
      return this;
    }

    /**
     * Models the part of setStyle that actually matters here: the real one
     * DESTROYS every source and layer that isn't in the incoming style. The
     * fake wipes them for the same reason — so a test can prove MapView puts
     * its own layers back, rather than passing against a fake that politely
     * kept them.
     */
    setStyle(style: unknown, opts?: unknown) {
      this.setStyleCalls.push({ style, opts });
      this.style = style;
      this.sources = {};
      this.layers = {};
      if (!FakeMap.slowStyle) this.finishStyle();
    }
    /** When true, a new style stays "loading" until `finishStyle` is called. */
    static slowStyle = false;
    finishStyle() {
      const fns = this.onceHandlers["styledata"] ?? [];
      this.onceHandlers["styledata"] = [];
      for (const fn of fns) fn();
    }

    getStyle() {
      return this.style;
    }
    getLayer(id: string) {
      return this.layers[id];
    }

    fire(type: string) {
      for (const h of this.handlers[type] ?? []) h();
    }

    fireLayerClick(layerId: string, event: unknown) {
      for (const h of this.layerHandlers[layerId]?.click ?? []) h(event);
    }
    fireLayerEvent(type: string, layerId: string, event: unknown) {
      for (const h of this.layerHandlers[layerId]?.[type] ?? []) h(event);
    }

    addSource(id: string, _spec: unknown) {
      this.sources[id] = new FakeGeoJSONSource();
    }
    getSource(id: string) {
      return this.sources[id];
    }
    addLayer(spec: FakeLayer) {
      this.layers[spec.id] = spec;
    }
    setLayoutProperty(id: string, key: string, value: unknown) {
      (this.layers[id].layout ??= {})[key] = value;
    }
    setLayerZoomRange(id: string, minzoom: number, maxzoom: number) {
      Object.assign(this.layers[id], { minzoom, maxzoom });
    }
    getCanvas() {
      return { style: {} } as HTMLCanvasElement;
    }
    getCenter() {
      return this.center;
    }
    getZoom() {
      return this.zoom;
    }
    getPitch() {
      return this.pitch;
    }
    getBearing() {
      return this.bearing;
    }
    jumpTo(opts: { center: [number, number]; zoom: number; pitch: number; bearing: number }) {
      this.jumpToCalls.push(opts);
      this.center = { lng: opts.center[0], lat: opts.center[1] };
      this.zoom = opts.zoom;
      this.pitch = opts.pitch;
      this.bearing = opts.bearing;
    }
    fitBoundsCalls: unknown[] = [];
    fitBounds(bounds: unknown, opts?: unknown) {
      this.fitBoundsCalls.push({ bounds, opts });
    }
    remove() {
      this.removed = true;
    }
  }

  return { FakeMap, FakeGeoJSONSource, FakePopup };
});

// setWorkerUrl is a required export now (MapView.tsx calls it at module load
// to fix a real worker-loading bug — see vite.config.ts's
// syncMapLibreWorkerAssets for the full story); it's a no-op stub here since
// this file mocks the whole Map lifecycle anyway.
vi.mock("maplibre-gl", () => ({ Map: FakeMap, Popup: FakePopup, setWorkerUrl: vi.fn() }));

import { ENGLISH_LABEL_EXPRESSION } from "./basemap";
import { MapView } from "./MapView";

// ---- fixtures, matching the real /geo/areas shape verified live ----

const AREAS_FC = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      id: 299,
      geometry: { type: "MultiPolygon", coordinates: [] },
      properties: {
        area_id: 299,
        name_en: "AL FURJAN",
        dld_area_code: "C-4",
        zone_name: null,
        has_boundary: true,
        metric_month: "2026-08-01",
        usage: "Residential",
        sale_median_price_m2: 15633.8,
        sale_cnt: 20,
        rent_median_annual_m2: 1033.26,
        rent_cnt: 105,
        gross_yield_pct: 6.61,
      },
    },
    {
      type: "Feature",
      id: 322,
      geometry: { type: "Point", coordinates: [55.4095044, 24.7765552] },
      properties: {
        area_id: 322,
        name_en: "AL HATHMAH",
        dld_area_code: "A-512",
        zone_name: null,
        has_boundary: false,
      },
    },
  ],
};

const PROJECTS_FC = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      id: 1,
      geometry: { type: "Point", coordinates: [55.14, 25.08] },
      properties: {
        project_id: 1,
        name_en: "MARINA HEIGHTS",
        area_id: 299,
        status: "Completed",
        geo_match_method: "area_centroid",
        is_precise: false,
        geo_building_count: null,
        geo_spread_m: null,
      },
    },
  ],
};

const BUILDINGS_FC = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      id: 10,
      geometry: { type: "Point", coordinates: [55.14, 25.08] },
      properties: {
        building_id: 10,
        name_en: "SEAPOINT TOWER 1",
        area_id: 299,
        project_id: 1,
        floors: 40,
        rooms: null,
        is_precise: true,
      },
    },
  ],
};

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}

function renderMapView() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MapView />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  FakeMap.instances = [];
  FakeMap.slowStyle = false;
  FakePopup.instances = [];
  useStore.setState({ state: defaultViewState(), past: [], future: [], lastPatchError: null });
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      // The basemap style is a real network fetch now (basemap.ts must rewrite
      // its labels to English before MapLibre sees it), so it needs a stub too
      // — including the `building` vector source the 3D layer borrows.
      if (url.includes("cartocdn.com"))
        return Promise.resolve(
          jsonResponse({
            version: 8,
            sources: { carto: { type: "vector", url: "https://example.invalid/t.json" } },
            layers: [
              {
                id: "place-label",
                type: "symbol",
                source: "carto",
                "source-layer": "place",
                layout: { "text-field": "{name}" },
              },
              { id: "building", type: "fill", source: "carto", "source-layer": "buildings" },
            ],
          }),
        );
      if (url.includes("/geo/areas")) return Promise.resolve(jsonResponse(AREAS_FC));
      if (url.includes("/geo/projects")) return Promise.resolve(jsonResponse(PROJECTS_FC));
      if (url.includes("/geo/buildings")) return Promise.resolve(jsonResponse(BUILDINGS_FC));
      // /dimensions/usages returns a bare array, unlike every other paged
      // dimension endpoint — core/queries.ts's useUsages() matches that
      // directly (verified live; see the coordinator's correction).
      if (url.includes("/dimensions/usages"))
        return Promise.resolve(jsonResponse([{ usage: "Residential", property_type_count: 10 }]));
      // The Selection filter mode's EntityPicker searches /dimensions/{kind}
      // (core/queries.ts's useEntitySearch) — a Page<T> envelope, matching
      // AREAS_FC's one real area so the picker has something to click.
      if (url.includes("/dimensions/areas"))
        return Promise.resolve(
          jsonResponse({ items: [{ id: 299, name_en: "AL FURJAN" }], total: 1, limit: 10, offset: 0, has_more: false }),
        );
      return Promise.resolve(jsonResponse({ items: [] }));
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("MapView lifecycle", () => {
  it("creates exactly one map on mount and removes it on unmount", () => {
    const { unmount } = renderMapView();
    expect(FakeMap.instances).toHaveLength(1);
    expect(FakeMap.instances[0].removed).toBe(false);
    unmount();
    expect(FakeMap.instances[0].removed).toBe(true);
  });

  it("adds the polygon, dot, project and building sources on load", () => {
    renderMapView();
    const m = FakeMap.instances[0];
    m.fire("load");
    expect(Object.keys(m.sources)).toEqual(
      expect.arrayContaining(["dxb-area-polygons", "dxb-area-dots", "dxb-projects", "dxb-buildings"]),
    );
  });
});

describe("MapView basemap", () => {
  it("installs a themed vector basemap and localizes its labels to English", async () => {
    renderMapView();
    const m = FakeMap.instances[0];
    m.fire("load");

    await waitFor(() => expect(m.setStyleCalls.length).toBeGreaterThan(0));
    const { style, opts } = m.setStyleCalls[0] as {
      style: { layers: Array<{ layout?: Record<string, unknown> }> };
      opts: { diff: boolean };
    };
    // Arabic-by-default `{name}` must have been rewritten before MapLibre saw it.
    expect(style.layers[0].layout?.["text-field"]).toEqual(ENGLISH_LABEL_EXPRESSION);
    // diff:false so the wipe is deterministic rather than a partial merge
    // between two unrelated vendor styles.
    expect(opts).toEqual({ diff: false });
  });

  it("re-adds its own sources after setStyle wipes them — the blank-map bug", async () => {
    // setStyle destroys every source and layer MapView added. Without the
    // re-add the map stays correctly themed and permanently empty, with no
    // error and no failed request to point at.
    renderMapView();
    const m = FakeMap.instances[0];
    m.fire("load");

    await waitFor(() => expect(m.setStyleCalls.length).toBeGreaterThan(0));
    expect(Object.keys(m.sources)).toEqual(
      expect.arrayContaining([
        "dxb-area-polygons",
        "dxb-area-dots",
        "dxb-projects",
        "dxb-buildings",
      ]),
    );
  });

  it("re-pushes area data after a restyle rather than leaving empty sources", async () => {
    renderMapView();
    const m = FakeMap.instances[0];
    m.fire("load");

    await waitFor(() => {
      const poly = m.getSource("dxb-area-polygons") as InstanceType<typeof FakeGeoJSONSource>;
      expect((poly.data as { features: unknown[] } | undefined)?.features).toHaveLength(1);
    });
  });

  it("survives a change made while a new style is still loading, and applies it after", async () => {
    // MapLibre throws on any layer change in that window. Uncaught in an
    // effect, that error unmounted the whole app: a blank page.
    FakeMap.slowStyle = true;
    renderMapView();
    const m = FakeMap.instances[0];
    m.fire("load");
    await waitFor(() => expect(m.setStyleCalls.length).toBeGreaterThan(0));

    act(() => useStore.getState().dispatch({ type: "map/set", patch: { encoding: "color" } }));
    expect(screen.getByRole("button", { name: "Flat" })).toHaveAttribute("aria-pressed", "true");

    act(() => m.finishStyle());
    await waitFor(() => expect(m.layers["dxb-area-fill"].layout?.visibility).toBe("visible"));
  });

  it("adds the 3D building layer from the basemap's own vector source", async () => {
    renderMapView();
    const m = FakeMap.instances[0];
    m.fire("load");
    await waitFor(() => expect(m.getLayer("dxb-basemap-buildings-3d")).toBeTruthy());
    expect(m.getLayer("dxb-basemap-buildings-3d").type).toBe("fill-extrusion");
  });

  it("keeps the data layers when the basemap fetch fails", async () => {
    // A CDN outage must not take the choropleth with it: the basemap is
    // context, the data is the product.
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        if (url.includes("cartocdn.com")) return Promise.reject(new Error("offline"));
        if (url.includes("/geo/areas")) return Promise.resolve(jsonResponse(AREAS_FC));
        if (url.includes("/dimensions/usages")) return Promise.resolve(jsonResponse([]));
        return Promise.resolve(
          jsonResponse({ type: "FeatureCollection", features: [], items: [] }),
        );
      }),
    );
    renderMapView();
    const m = FakeMap.instances[0];
    m.fire("load");

    await waitFor(() => {
      const poly = m.getSource("dxb-area-polygons") as InstanceType<typeof FakeGeoJSONSource>;
      expect((poly.data as { features: unknown[] } | undefined)?.features).toHaveLength(1);
    });
    expect(m.setStyleCalls).toHaveLength(0);
  });
});

describe("MapView data flow", () => {
  it("splits fetched areas into the polygon source and the dot source honestly", async () => {
    renderMapView();
    const m = FakeMap.instances[0];
    m.fire("load");

    await waitFor(() => {
      const poly = m.getSource("dxb-area-polygons") as InstanceType<typeof FakeGeoJSONSource>;
      expect((poly.data as { features: unknown[] }).features).toHaveLength(1);
    });
    const dots = m.getSource("dxb-area-dots") as InstanceType<typeof FakeGeoJSONSource>;
    const polys = m.getSource("dxb-area-polygons") as InstanceType<typeof FakeGeoJSONSource>;
    expect((dots.data as { features: { properties: { area_id: number } }[] }).features[0].properties.area_id).toBe(
      322,
    );
    expect((polys.data as { features: { properties: { area_id: number } }[] }).features[0].properties.area_id).toBe(
      299,
    );
  });

  it("clicking an area feature sets selectedAreaId, which the store then exposes", async () => {
    renderMapView();
    const m = FakeMap.instances[0];
    m.fire("load");
    await waitFor(() => expect(Object.keys(m.sources).length).toBeGreaterThan(0));

    m.fireLayerClick("dxb-area-fill", { features: [{ properties: { area_id: 299 } }] });

    await waitFor(() => expect(useStore.getState().state.map.selectedAreaId).toBe(299));
    // The detail panel should now render the clicked area's name.
    expect(await screen.findByRole("heading", { name: "Al Furjan" })).toBeInTheDocument();
  });

  it("clicking a project sets selectedProjectId AND clears an existing area selection", async () => {
    // The mutual-exclusion requirement: only one DetailPanel should ever be
    // open. Without the clear, clicking a project while an area's panel was
    // showing would leave a stale selectedAreaId behind.
    renderMapView();
    const m = FakeMap.instances[0];
    m.fire("load");
    await waitFor(() => expect(Object.keys(m.sources).length).toBeGreaterThan(0));

    m.fireLayerClick("dxb-area-fill", { features: [{ properties: { area_id: 299 } }] });
    await waitFor(() => expect(useStore.getState().state.map.selectedAreaId).toBe(299));

    m.fireLayerClick("dxb-projects-circle", { features: [{ properties: { project_id: 1 } }] });

    await waitFor(() => expect(useStore.getState().state.map.selectedProjectId).toBe(1));
    expect(useStore.getState().state.map.selectedAreaId).toBeNull();
  });

  it("clicking a building's extrusion bar sets selectedBuildingId and clears the project selection", async () => {
    renderMapView();
    const m = FakeMap.instances[0];
    m.fire("load");
    await waitFor(() => expect(Object.keys(m.sources).length).toBeGreaterThan(0));

    m.fireLayerClick("dxb-project-extrusion", { features: [{ properties: { project_id: 1 } }] });
    await waitFor(() => expect(useStore.getState().state.map.selectedProjectId).toBe(1));

    m.fireLayerClick("dxb-building-extrusion", { features: [{ properties: { building_id: 10 } }] });

    await waitFor(() => expect(useStore.getState().state.map.selectedBuildingId).toBe(10));
    expect(useStore.getState().state.map.selectedProjectId).toBeNull();
  });

  it("hovering a coarse (area_centroid) project shows the approximate-location warning", async () => {
    renderMapView();
    const m = FakeMap.instances[0];
    m.fire("load");
    await waitFor(() => expect(Object.keys(m.sources).length).toBeGreaterThan(0));

    m.fireLayerEvent("mousemove", "dxb-projects-circle", {
      lngLat: { lng: 55.14, lat: 25.08 },
      features: [{ properties: { name_en: "MARINA HEIGHTS", is_precise: false } }],
    });

    expect(FakePopup.instances).toHaveLength(1);
    expect(FakePopup.instances[0].html).toContain("Marina Heights");
    expect(FakePopup.instances[0].html).toMatch(/Approximate location/);
    expect(FakePopup.instances[0].addedTo).toBe(m);
  });

  it("hovering a precise project shows no warning", async () => {
    renderMapView();
    const m = FakeMap.instances[0];
    m.fire("load");
    await waitFor(() => expect(Object.keys(m.sources).length).toBeGreaterThan(0));

    m.fireLayerEvent("mousemove", "dxb-projects-circle", {
      lngLat: { lng: 55.14, lat: 25.08 },
      features: [{ properties: { name_en: "PRECISE TOWER", is_precise: true } }],
    });

    expect(FakePopup.instances[0].html).not.toMatch(/Approximate location/);
  });

  it("leaving a project layer removes the hover popup", async () => {
    renderMapView();
    const m = FakeMap.instances[0];
    m.fire("load");
    await waitFor(() => expect(Object.keys(m.sources).length).toBeGreaterThan(0));

    m.fireLayerEvent("mousemove", "dxb-projects-circle", {
      lngLat: { lng: 55.14, lat: 25.08 },
      features: [{ properties: { name_en: "X", is_precise: true } }],
    });
    expect(FakePopup.instances[0].removed).toBe(false);

    m.fireLayerEvent("mouseleave", "dxb-projects-circle", {});
    expect(FakePopup.instances[0].removed).toBe(true);
  });

  it("shows project dots in colour encoding and extrusion bars in height encoding", async () => {
    renderMapView();
    const m = FakeMap.instances[0];
    m.fire("load");
    await waitFor(() => expect(Object.keys(m.sources).length).toBeGreaterThan(0));
    // encoding defaults to "height" now (the app opens on the map in 3D) —
    // seed "color" explicitly so this test still exercises the real
    // color→height transition instead of starting from it for free.
    useStore.getState().dispatch({
      type: "map/set",
      patch: { granularity: "projects", encoding: "color" },
    });

    await waitFor(() => expect(m.layers["dxb-projects-circle"].layout?.visibility).toBe("visible"));
    expect(m.layers["dxb-project-extrusion"].layout?.visibility).toBe("none");

    useStore.getState().dispatch({ type: "map/set", patch: { encoding: "height" } });

    await waitFor(() => expect(m.layers["dxb-project-extrusion"].layout?.visibility).toBe("visible"));
    expect(m.layers["dxb-projects-circle"].layout?.visibility).toBe("none");
  });

  it("shows buildings as dots from afar and as bars up close, so 3D never looks empty", async () => {
    renderMapView();
    const m = FakeMap.instances[0];
    m.fire("load");
    await waitFor(() => expect(Object.keys(m.sources).length).toBeGreaterThan(0));
    useStore.getState().dispatch({
      type: "map/set",
      patch: { granularity: "buildings", encoding: "color" },
    });

    await waitFor(() => expect(m.layers["dxb-buildings-circle"].layout?.visibility).toBe("visible"));
    expect(m.layers["dxb-building-extrusion"].layout?.visibility).toBe("none");
    expect(m.layers["dxb-buildings-circle"].maxzoom).toBe(24);

    useStore.getState().dispatch({ type: "map/set", patch: { encoding: "height" } });

    await waitFor(() => expect(m.layers["dxb-building-extrusion"].layout?.visibility).toBe("visible"));
    expect(m.layers["dxb-buildings-circle"].layout?.visibility).toBe("visible");
    // The dots stop exactly where the bars start: no gap, and no overlap.
    expect(m.layers["dxb-buildings-circle"].maxzoom).toBe(12);
    expect(m.layers["dxb-building-extrusion"].minzoom).toBe(12);
  });

  it("moveend writes the settled camera back into ViewState", () => {
    renderMapView();
    const m = FakeMap.instances[0];
    m.center = { lng: 55.3, lat: 25.2 };
    m.zoom = 11;
    m.pitch = 20;
    m.bearing = 5;
    m.fire("moveend");
    expect(useStore.getState().state.map.viewport).toEqual({
      lng: 55.3,
      lat: 25.2,
      zoom: 11,
      pitch: 20,
      bearing: 5,
    });
  });

  it("a manually-picked granularity survives panning/zooming — the reported bug", () => {
    // Granularity used to auto-switch on zoomend, which meant picking
    // "Buildings" and then so much as panning (zoomend can fire from float
    // drift during a drag, not only a deliberate scroll-zoom) silently flipped
    // it back to "Areas" with no click from the user. Regression guard for
    // that exact report: granularity is purely user/URL-driven now.
    renderMapView();
    useStore.getState().dispatch({ type: "map/set", patch: { granularity: "buildings" } });
    const m = FakeMap.instances[0];
    m.zoom = 9; // an "areas" zoom level, if auto-switching still existed
    m.fire("zoomend");
    m.fire("moveend");
    expect(useStore.getState().state.map.granularity).toBe("buildings");
  });
});

describe("MapView controls", () => {
  it("changing semantics dispatches map/set and re-renders the legend", async () => {
    renderMapView();
    fireEvent.click(screen.getByRole("button", { name: "Yield" }));
    expect(useStore.getState().state.map.semantics).toBe("yield");
    expect(await screen.findByText(/Gross yield/)).toBeInTheDocument();
  });

  it("switching encoding to height bumps pitch when the camera is flat", () => {
    // encoding/pitch both default to their "already 3D" values now — seed a
    // flat starting point so this test still exercises the real transition.
    useStore.setState((prev) => ({
      state: {
        ...prev.state,
        map: { ...prev.state.map, encoding: "color", viewport: { ...prev.state.map.viewport, pitch: 0 } },
      },
    }));
    renderMapView();
    fireEvent.click(screen.getByRole("button", { name: "3D" }));
    const s = useStore.getState().state.map;
    expect(s.encoding).toBe("height");
    expect(s.viewport.pitch).toBeGreaterThan(0);
  });

  it("does not fight a pitch the user already set when toggling encoding", () => {
    useStore.setState((prev) => ({
      state: {
        ...prev.state,
        map: { ...prev.state.map, encoding: "color", viewport: { ...prev.state.map.viewport, pitch: 30 } },
      },
    }));
    renderMapView();
    fireEvent.click(screen.getByRole("button", { name: "3D" }));
    expect(useStore.getState().state.map.viewport.pitch).toBe(30);
  });
});

describe("MapView selection — always visible, empty means show all", () => {
  it("shows the picker for the current granularity at once, with no separate mode toggle", () => {
    renderMapView();
    expect(screen.queryByRole("button", { name: "Selection" })).not.toBeInTheDocument();
    // Default granularity is "areas".
    expect(screen.getByLabelText("Search areas")).toBeInTheDocument();
  });

  it("hides the whole filter panel and brings it back as it was, keeping focus on the button", () => {
    renderMapView();
    const hide = screen.getByRole("button", { name: "Hide" });
    hide.focus();
    fireEvent.click(hide);
    expect(screen.queryByRole("group", { name: "Measure" })).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();

    const show = screen.getByRole("button", { name: "Show filters" });
    expect(show).toHaveFocus();
    fireEvent.click(show);
    expect(screen.getByRole("group", { name: "Measure" })).toBeInTheDocument();
  });

  it("switching granularity while a selection is picked clears it — stale ids would silently scope nothing", () => {
    useStore.getState().dispatch({ type: "map/set", patch: { selectedIds: [299] } });
    renderMapView();
    fireEvent.click(screen.getByRole("button", { name: "Projects" }));
    expect(useStore.getState().state.map.selectedIds).toEqual([]);
    expect(useStore.getState().state.map.granularity).toBe("projects");
  });

  it("picking an entity scopes the map's geo request to exactly that id", async () => {
    renderMapView();
    const m = FakeMap.instances[0];
    m.fire("load");
    await waitFor(() => expect(Object.keys(m.sources).length).toBeGreaterThan(0));

    fireEvent.focus(screen.getByLabelText("Search areas"));
    fireEvent.click(await screen.findByRole("option", { name: "Al Furjan" }));

    expect(useStore.getState().state.map.selectedIds).toEqual([299]);

    await waitFor(() => {
      const poly = m.getSource("dxb-area-polygons") as InstanceType<typeof FakeGeoJSONSource>;
      // Once /geo/areas is re-fetched with area_ids=299, the response IS the
      // fixture (which only ever has one qualifying area anyway) — the real
      // assertion that matters is in styling.test.ts's "sends area_ids"
      // tests; this confirms the wiring reaches the network call at all.
      expect((poly.data as { features: unknown[] } | undefined)?.features.length).toBeGreaterThan(0);
    });
  });

  it("fits the camera to a new project selection", async () => {
    renderMapView();
    const m = FakeMap.instances[0];
    m.fire("load");
    await waitFor(() => expect(Object.keys(m.sources).length).toBeGreaterThan(0));

    useStore.getState().dispatch({
      type: "map/set",
      patch: { granularity: "projects", selectedIds: [1] },
    });

    await waitFor(() => expect(m.fitBoundsCalls.length).toBeGreaterThan(0));
    const { bounds } = m.fitBoundsCalls[0] as { bounds: [[number, number], [number, number]] };
    // PROJECTS_FC's one feature sits at [55.14, 25.08].
    expect(bounds[0][0]).toBeCloseTo(55.14, 5);
    expect(bounds[0][1]).toBeCloseTo(25.08, 5);
  });

  it("does not re-fit on an unrelated refetch of the same already-fitted selection", async () => {
    renderMapView();
    const m = FakeMap.instances[0];
    m.fire("load");
    await waitFor(() => expect(Object.keys(m.sources).length).toBeGreaterThan(0));

    useStore.getState().dispatch({
      type: "map/set",
      patch: { granularity: "projects", selectedIds: [1] },
    });
    await waitFor(() => expect(m.fitBoundsCalls.length).toBe(1));

    // A change that re-fetches the same scoped entities (e.g. a usage
    // filter tweak) must not re-snap a camera the user may have since panned.
    useStore.getState().dispatch({ type: "map/set", patch: { usage: "Residential" } });
    await waitFor(() => expect(useStore.getState().state.map.usage).toBe("Residential"));
    expect(m.fitBoundsCalls.length).toBe(1);
  });

  it("clearing the selection and picking again resets the fit-tracking so it fits again", async () => {
    renderMapView();
    const m = FakeMap.instances[0];
    m.fire("load");
    await waitFor(() => expect(Object.keys(m.sources).length).toBeGreaterThan(0));

    useStore.getState().dispatch({
      type: "map/set",
      patch: { granularity: "projects", selectedIds: [1] },
    });
    await waitFor(() => expect(m.fitBoundsCalls.length).toBe(1));

    useStore.getState().dispatch({ type: "map/set", patch: { selectedIds: [] } });
    // Awaited so React actually flushes the intermediate empty-selection
    // render — two dispatches back-to-back would otherwise batch, and the
    // effect would only ever observe the final state, never resetting in
    // between.
    await waitFor(() => expect(useStore.getState().state.map.selectedIds).toEqual([]));
    useStore.getState().dispatch({ type: "map/set", patch: { selectedIds: [1] } });

    await waitFor(() => expect(m.fitBoundsCalls.length).toBe(2));
  });
});
