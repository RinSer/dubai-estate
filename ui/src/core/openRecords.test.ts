import { describe, expect, it } from "vitest";
import { missingRequiredFilter } from "./entities";
import { withHistoryOf, withRecordsOf } from "./openRecords";
import { reducer } from "./reducer";
import { defaultViewState, viewStateSchema } from "./viewstate";

describe("going on from a place on the map", () => {
  it("opens its history on the measure the map was showing", () => {
    const s = reducer(defaultViewState(), { type: "map/set", patch: { semantics: "yield", usage: null } });
    const next = withHistoryOf(s, "project", [7]);
    expect(next.view).toBe("dashboard");
    expect(next.dashboard).toMatchObject({
      entityType: "project",
      entityIds: [7],
      metric: "gross_yield_pct",
      usage: null,
    });
    expect(viewStateSchema.safeParse(next).success).toBe(true);
  });

  it("opens only that place's sales, dropping filters left from before", () => {
    const s = reducer(defaultViewState(), { type: "listing/setFilter", key: "price_min", value: 5 });
    const { view, listing } = withRecordsOf(s, "transactions", "building", 10);
    expect(view).toBe("listing");
    expect(listing.filters).toEqual({ building_id: 10, usage: "Residential", txn_group: "Sales" });
    expect(missingRequiredFilter(listing.entity, listing.filters)).toBe(false);
  });

  it("opens rent contracts without the sales-only filter", () => {
    const { listing } = withRecordsOf(defaultViewState(), "rents", "area", 299);
    expect(listing.entity).toBe("rents");
    expect(listing.filters).toEqual({ area_id: 299, usage: "Residential" });
  });
});
