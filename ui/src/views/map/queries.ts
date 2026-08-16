/**
 * Map-specific React Query hooks.
 *
 * `/geo/projects` and `/geo/buildings` now carry metrics the same way
 * `/geo/areas` does (Phase 3), so all three vary with the same filter set —
 * semantics's underlying month range/usage/min-sample, not the `semantics`
 * value itself (that only picks which already-fetched field to read; see
 * `metricValue`). Query keys reflect exactly that: projects/buildings refetch
 * on the same filters areas do, plus their own scope (a project id set, or
 * the selected area for buildings).
 */

import { useQuery } from "@tanstack/react-query";
import { apiGet } from "../../core/client";
import type { MapState } from "../../core/viewstate";
import { buildAreasParams, buildBuildingsParams, buildProjectsParams } from "./styling";
import type { AreaFeatureCollection, BuildingFeatureCollection, ProjectFeatureCollection } from "./types";

/** The mart is refreshed by the daily pipeline at most; no point refetching
 * more often than that within a session. */
const GEO_STALE_MS = 5 * 60 * 1000;

export function useAreasGeo(map: MapState) {
  const params = buildAreasParams(map);
  return useQuery({
    queryKey: ["geo-areas", params],
    queryFn: () => apiGet<AreaFeatureCollection>("/geo/areas", params),
    staleTime: GEO_STALE_MS,
  });
}

export function useProjectsGeo(enabled: boolean, map: MapState) {
  const params = buildProjectsParams(map);
  return useQuery({
    queryKey: ["geo-projects", params],
    queryFn: () => apiGet<ProjectFeatureCollection>("/geo/projects", params),
    enabled,
    staleTime: GEO_STALE_MS,
  });
}

export function useBuildingsGeo(enabled: boolean, map: MapState) {
  const params = buildBuildingsParams(map);
  return useQuery({
    queryKey: ["geo-buildings", params],
    queryFn: () => apiGet<BuildingFeatureCollection>("/geo/buildings", params),
    enabled,
    staleTime: GEO_STALE_MS,
  });
}
