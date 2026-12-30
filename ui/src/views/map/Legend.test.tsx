/**
 * Legend: one component reused across all three granularities. These tests
 * cover the plan's explicit ask — an honest "no geocoded buildings here"
 * empty state — plus that switching granularity actually switches which
 * feature set and which honesty marks are shown, not just which title.
 */

import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Legend } from "./Legend";
import type { AreaFeatureCollection, BuildingFeatureCollection, ProjectFeatureCollection } from "./types";

function areaFC(hasBoundaryCount: number, dotsCount: number): AreaFeatureCollection {
  const features: AreaFeatureCollection["features"] = [];
  for (let i = 0; i < hasBoundaryCount; i++) {
    features.push({
      type: "Feature",
      id: i,
      geometry: { type: "Polygon", coordinates: [] },
      properties: {
        area_id: i,
        name_en: `A${i}`,
        dld_area_code: null,
        zone_name: null,
        has_boundary: true,
        sale_median_price_m2: 10000 + i,
        sale_cnt: 20,
      },
    });
  }
  for (let i = 0; i < dotsCount; i++) {
    features.push({
      type: "Feature",
      id: 100 + i,
      geometry: { type: "Point", coordinates: [55, 25] },
      properties: {
        area_id: 100 + i,
        name_en: `D${i}`,
        dld_area_code: null,
        zone_name: null,
        has_boundary: false,
      },
    });
  }
  return { type: "FeatureCollection", features };
}

function projectFC(preciseCount: number, coarseCount: number): ProjectFeatureCollection {
  const features: ProjectFeatureCollection["features"] = [];
  for (let i = 0; i < preciseCount; i++) {
    features.push({
      type: "Feature",
      id: i,
      geometry: { type: "Point", coordinates: [55, 25] },
      properties: {
        project_id: i,
        name_en: `P${i}`,
        area_id: 1,
        status: null,
        geo_match_method: "building_centroid",
        is_precise: true,
        geo_building_count: null,
        geo_spread_m: null,
        sale_median_price_m2: 12000,
        sale_cnt: 10,
      },
    });
  }
  for (let i = 0; i < coarseCount; i++) {
    features.push({
      type: "Feature",
      id: 100 + i,
      geometry: { type: "Point", coordinates: [55, 25] },
      properties: {
        project_id: 100 + i,
        name_en: `C${i}`,
        area_id: 1,
        status: null,
        geo_match_method: "area_centroid",
        is_precise: false,
        geo_building_count: null,
        geo_spread_m: null,
      },
    });
  }
  return { type: "FeatureCollection", features };
}

const EMPTY_BUILDINGS: BuildingFeatureCollection = { type: "FeatureCollection", features: [] };

describe("Legend — areas", () => {
  it("shows the boundary/dot honesty split, as points in colour encoding", () => {
    render(
      <Legend
        granularity="areas"
        encoding="color"
        areas={areaFC(3, 1)}
        projects={undefined}
        buildings={undefined}
        semantics="sales"
      />,
    );
    expect(screen.getByText(/1 of 4 areas have no published outline, so each is a dot/)).toBeInTheDocument();
    expect(screen.getByText(/Grey: no records for these filters \(1\)/)).toBeInTheDocument();
  });

  it("calls the same boundary-less areas bars, not points, in height encoding", () => {
    render(
      <Legend
        granularity="areas"
        encoding="height"
        areas={areaFC(3, 1)}
        projects={undefined}
        buildings={undefined}
        semantics="sales"
      />,
    );
    expect(screen.getByText(/1 of 4 areas have no published outline, so each is a square bar/)).toBeInTheDocument();
    expect(screen.queryByText(/is a dot/)).not.toBeInTheDocument();
  });
});

describe("Legend — projects", () => {
  it("shows the approximate-location count instead of the boundary split", () => {
    render(
      <Legend
        granularity="projects"
        encoding="color"
        areas={undefined}
        projects={projectFC(2, 1)}
        buildings={undefined}
        semantics="sales"
      />,
    );
    expect(screen.getByText(/1 of 3 projects have no exact position/)).toBeInTheDocument();
    expect(screen.queryByText(/published outline/)).not.toBeInTheDocument();
  });
});

describe("Legend — buildings, the empty-state requirement", () => {
  it("explains a genuinely empty scope rather than showing a bare, unexplained ramp-less panel", () => {
    // This is the case that made the map look broken before Phase 4: most
    // areas (148 of 191) have zero geocoded buildings at all.
    render(
      <Legend
        granularity="buildings"
        encoding="color"
        areas={undefined}
        projects={undefined}
        buildings={EMPTY_BUILDINGS}
        semantics="sales"
      />,
    );
    expect(screen.getByText(/No buildings are placed on the map here yet/)).toBeInTheDocument();
    // The generic "no X qualify" message would be redundant/confusing here —
    // the specific explanation above already covers it.
    expect(screen.queryByText(/Nothing matches these filters/)).not.toBeInTheDocument();
  });

  it("shows the normal ramp once there ARE geocoded buildings in scope", () => {
    const buildings: BuildingFeatureCollection = {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          id: 1,
          geometry: { type: "Point", coordinates: [55, 25] },
          properties: {
            building_id: 1,
            name_en: "TOWER",
            area_id: 1,
            project_id: null,
            floors: null,
            rooms: null,
            is_precise: true,
            sale_median_price_m2: 15000,
            sale_cnt: 8,
          },
        },
      ],
    };
    render(
      <Legend
        granularity="buildings"
        encoding="color"
        areas={undefined}
        projects={undefined}
        buildings={buildings}
        semantics="sales"
      />,
    );
    expect(screen.queryByText(/No buildings are placed on the map here yet/)).not.toBeInTheDocument();
  });
});
