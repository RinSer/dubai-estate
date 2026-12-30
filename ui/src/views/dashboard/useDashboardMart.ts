/**
 * Data hooks for the dashboard view.
 *
 * Deliberately not folded into `core/queries.ts`: these are dashboard-only
 * shapes (a batched monthly series, lazy id->name resolution for the picker)
 * that no other view needs, and the shared file is explicitly reserved for
 * lookups more than one view depends on.
 */

import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { apiGet } from "../../core/client";
import type { components } from "../../core/api-types";
import type { DashboardState } from "../../core/viewstate";

export type MartPage = components["schemas"]["MartPage"];
export type AreaRow = components["schemas"]["Area"];
export type ProjectRow = components["schemas"]["Project"];

/** Cap requested rows at the API's own max page size (config.py `max_page_limit`). */
const MART_LIMIT = 1000;

/** A stop for a runaway loop, far above eight places times every month and use. */
const MAX_ROWS = 20_000;

/**
 * The batched monthly series for every currently-selected entity, one
 * request for the whole comparison — the API accepts a comma-separated id
 * list precisely so the multi-select UX doesn't fan out into N requests.
 */
export function useDashboardMart(state: DashboardState) {
  const { entityType, entityIds, usage, monthFrom, monthTo, minSample, includeFuture } = state;
  const idsCsv = entityIds.length ? entityIds.join(",") : undefined;
  const path = entityType === "area" ? "/marts/area-monthly" : "/marts/project-monthly";
  const idsKey = entityType === "area" ? "area_ids" : "project_ids";

  return useQuery({
    queryKey: [
      "dashboard-mart",
      entityType,
      entityIds,
      usage,
      monthFrom,
      monthTo,
      minSample,
      includeFuture,
    ],
    queryFn: async () => {
      const page = (offset: number) =>
        apiGet<MartPage>(path, {
          [idsKey]: idsCsv,
          usage: usage ?? undefined,
          month_from: monthFrom ?? undefined,
          month_to: monthTo ?? undefined,
          min_sample: minSample ?? undefined,
          include_future: includeFuture,
          limit: MART_LIMIT,
          offset,
        });
      // Several places with decades of months do not fit in one page. Stopping
      // at the first would draw a history that ends early and look complete.
      const first = await page(0);
      const items = [...first.items];
      let more = first.has_more;
      while (more && items.length < MAX_ROWS) {
        const next = await page(items.length);
        items.push(...next.items);
        more = next.has_more && next.items.length > 0;
      }
      return { ...first, items };
    },
    enabled: entityIds.length > 0,
  });
}

/**
 * Resolves names for ids the mart response didn't cover — e.g. an id with
 * zero qualifying rows in the current filter window (never returned by the
 * mart, so it never carries a `name_en`), or a freshly restored URL that
 * names an entity before any mart data has loaded. Only fetches ids actually
 * missing from `known`, and only while there are any.
 */
export function useEntityNameFallback(
  entityType: DashboardState["entityType"],
  ids: number[],
  known: Map<number, string>,
) {
  const missing = useMemo(
    () => ids.filter((id) => !known.has(id)).sort((a, b) => a - b),
    [ids, known],
  );

  return useQuery({
    queryKey: ["dashboard-entity-names", entityType, missing],
    queryFn: async () => {
      const path = entityType === "area" ? "/dimensions/areas" : "/dimensions/projects";
      const rows = await Promise.all(
        missing.map((id) =>
          apiGet<AreaRow | ProjectRow>(`${path}/${id}`).catch(() => null),
        ),
      );
      const out = new Map<number, string>();
      rows.forEach((row, i) => {
        if (row) out.set(missing[i], row.name_en);
      });
      return out;
    },
    enabled: missing.length > 0,
    staleTime: 30 * 60 * 1000,
  });
}
