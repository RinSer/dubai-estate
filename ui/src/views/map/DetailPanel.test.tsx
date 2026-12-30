/**
 * DetailPanel: exactly one of three entity kinds, looked up from whichever
 * `/geo/*` payload is already loaded. Areas, projects and buildings each have
 * a dedicated branch — these tests exercise each one, plus the two honesty
 * requirements the plan called for: a coarse project shows its warning, and
 * a building never claims a rent/yield figure that cannot exist.
 */

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DetailPanel } from "./DetailPanel";
import type { AreaFeatureCollection, BuildingFeatureCollection, ProjectFeatureCollection } from "./types";

const AREAS: AreaFeatureCollection = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      id: 299,
      geometry: { type: "Polygon", coordinates: [] },
      properties: {
        area_id: 299,
        name_en: "AL FURJAN",
        dld_area_code: "C-4",
        zone_name: "Zone 5",
        has_boundary: true,
        metric_month: "2026-06-01",
        usage: "Residential",
        sale_median_price_m2: 12000,
        sale_cnt: 40,
        rent_median_annual_m2: 900,
        rent_cnt: 20,
        gross_yield_pct: 7.5,
      },
    },
  ],
};

const PROJECTS: ProjectFeatureCollection = {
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
        geo_match_method: "building_centroid",
        is_precise: true,
        geo_building_count: 3,
        geo_spread_m: 60,
        metric_month: "2026-06-01",
        usage: "Residential",
        sale_median_price_m2: 15000,
        sale_cnt: 12,
        rent_median_annual_m2: 1100,
        rent_cnt: 6,
        gross_yield_pct: 6.9,
      },
    },
    {
      type: "Feature",
      id: 2,
      geometry: { type: "Point", coordinates: [55.2, 25.1] },
      properties: {
        project_id: 2,
        name_en: "COARSE GARDENS",
        area_id: 299,
        status: "Under construction",
        geo_match_method: "area_centroid",
        is_precise: false,
        geo_building_count: null,
        geo_spread_m: null,
      },
    },
  ],
};

const BUILDINGS: BuildingFeatureCollection = {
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
        usage: "Residential",
        sale_median_price_m2: 16000,
        sale_cnt: 5,
        sample_tier: "thin",
      },
    },
  ],
};

describe("DetailPanel — area", () => {
  it("renders the area's name, code and headline metric", () => {
    render(
      <DetailPanel
        selection={{ kind: "area", id: 299 }}
        areas={AREAS}
        projects={undefined}
        buildings={undefined}
        semantics="sales"
        onClose={vi.fn()}
        onOpen={vi.fn()}
      />,
    );
    expect(screen.getByText("Al Furjan")).toBeInTheDocument();
    expect(screen.getByText(/C-4/)).toBeInTheDocument();
    expect(screen.getByText(/June 2026/)).toBeInTheDocument();
  });

  it("shows a loading state rather than crashing when the feature isn't in the payload yet", () => {
    render(
      <DetailPanel
        selection={{ kind: "area", id: 999 }}
        areas={AREAS}
        projects={undefined}
        buildings={undefined}
        semantics="sales"
        onClose={vi.fn()}
        onOpen={vi.fn()}
      />,
    );
    expect(screen.getAllByText("Loading…").length).toBeGreaterThan(0);
  });
});

describe("DetailPanel — where it leads", () => {
  it("opens the place's history, sales and leases", () => {
    const onOpen = vi.fn();
    render(
      <DetailPanel
        selection={{ kind: "area", id: 299 }}
        areas={AREAS}
        projects={undefined}
        buildings={undefined}
        semantics="sales"
        onClose={vi.fn()}
        onOpen={onOpen}
      />,
    );
    for (const name of ["See its history", "See the sales", "See the leases"]) {
      fireEvent.click(screen.getByRole("button", { name }));
    }
    expect(onOpen.mock.calls.flat()).toEqual(["history", "sales", "rents"]);
  });
});

describe("DetailPanel — project", () => {
  it("renders a precise project with no warning", () => {
    render(
      <DetailPanel
        selection={{ kind: "project", id: 1 }}
        areas={undefined}
        projects={PROJECTS}
        buildings={undefined}
        semantics="sales"
        onClose={vi.fn()}
        onOpen={vi.fn()}
      />,
    );
    expect(screen.getByText("Marina Heights")).toBeInTheDocument();
    expect(screen.queryByText(/Approximate location/)).not.toBeInTheDocument();
  });

  it("warns on a coarse (area_centroid) project — the honesty requirement in place of a different mark", () => {
    render(
      <DetailPanel
        selection={{ kind: "project", id: 2 }}
        areas={undefined}
        projects={PROJECTS}
        buildings={undefined}
        semantics="sales"
        onClose={vi.fn()}
        onOpen={vi.fn()}
      />,
    );
    expect(screen.getByText("Coarse Gardens")).toBeInTheDocument();
    expect(screen.getByText(/Approximate location/)).toBeInTheDocument();
  });
});

describe("DetailPanel — building", () => {
  it("renders sales metrics normally", () => {
    render(
      <DetailPanel
        selection={{ kind: "building", id: 10 }}
        areas={undefined}
        projects={undefined}
        buildings={BUILDINGS}
        semantics="sales"
        onClose={vi.fn()}
        onOpen={vi.fn()}
      />,
    );
    expect(screen.getByText("Seapoint Tower 1")).toBeInTheDocument();
    expect(screen.getByText(/40 floors/)).toBeInTheDocument();
  });

  it("says rent/yield cannot exist at building grain, rather than showing an empty metric", () => {
    // The honesty distinction this guards: "no rent data yet" (an empty
    // HeadlineMetric) would be misleading here — it never CAN exist, because
    // no rent contract carries a building id.
    render(
      <DetailPanel
        selection={{ kind: "building", id: 10 }}
        areas={undefined}
        projects={undefined}
        buildings={BUILDINGS}
        semantics="rents"
        onClose={vi.fn()}
        onOpen={vi.fn()}
      />,
    );
    expect(screen.getByText(/a registered lease names the project, never the building/i)).toBeInTheDocument();
  });
});
