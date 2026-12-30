/**
 * The two ways onward from a place on the map: its history, and the records
 * behind its figures. Each returns a whole ViewState, so going there is one
 * step to undo.
 */

import type { EntityKind } from "./queries";
import { defaultViewState, type DashboardMetric, type ListingFilters, type MapSemantics, type ViewState } from "./viewstate";

const METRIC: Record<MapSemantics, DashboardMetric> = {
  sales: "sale_median_price_m2",
  rents: "rent_median_annual_m2",
  yield: "gross_yield_pct",
};

export function withHistoryOf(state: ViewState, kind: "area" | "project", ids: number[]): ViewState {
  return {
    ...state,
    view: "dashboard",
    dashboard: {
      ...defaultViewState().dashboard,
      entityType: kind,
      entityIds: ids,
      metric: METRIC[state.map.semantics],
      usage: state.map.usage,
    },
  };
}

export function withRecordsOf(
  state: ViewState,
  entity: "transactions" | "rents",
  kind: EntityKind,
  id: number,
): ViewState {
  const filters: ListingFilters = { [`${kind}_id`]: id };
  if (state.map.usage) filters.usage = state.map.usage;
  // Mortgages and gifts are registered too, but their amounts are not prices.
  if (entity === "transactions") filters.txn_group = "Sales";
  return { ...state, view: "listing", listing: { ...defaultViewState().listing, entity, filters } };
}
