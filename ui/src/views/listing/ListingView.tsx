/**
 * The listing view: a configurable data table over the five entities in
 * entities.ts. Deliberately generic — nothing here names a specific entity
 * or column; every control is driven by `ENTITIES[state.listing.entity]` so
 * a new entity added to entities.ts needs no changes here.
 *
 * All configuration lives in `state.listing` (viewstate.ts), never in local
 * `useState` — that's what makes the view's URL shareable and lets the
 * copilot drive it through the same reducer a click goes through.
 */

import { useCallback } from "react";
import { ENTITIES } from "../../core/entities";
import { useStore } from "../../core/store";
import { LISTING_ENTITIES, type ListingEntity, type ListingFilters } from "../../core/viewstate";
import { EmptyState, ErrorNote, Note, Segments, Spinner } from "../../ui/components";
import { ColumnPicker } from "./ColumnPicker";
import { FilterBar } from "./FilterBar";
import { ListingTable } from "./ListingTable";
import "./listing.css";
import { Pagination } from "./Pagination";
import { useListingQuery } from "./useListingQuery";

export function ListingView() {
  const listing = useStore((s) => s.state.listing);
  const dispatch = useStore((s) => s.dispatch);

  const setFilter = useCallback(
    (key: keyof ListingFilters, value: unknown) => dispatch({ type: "listing/setFilter", key, value }),
    [dispatch],
  );

  const entity = ENTITIES[listing.entity];
  const activeColumnIds = listing.columns.length
    ? listing.columns
    : entity.columns.filter((c) => c.default).map((c) => c.id);
  const visibleColumns = entity.columns.filter((c) => activeColumnIds.includes(c.id));

  const { data, isLoading, isFetching, error, missing } = useListingQuery(listing);

  const missingLabels = missing
    ? (entity.requiresOneOf ?? []).map((id) => entity.filters.find((f) => f.id === id)?.label ?? id)
    : [];

  return (
    <div className="page listing-page">
      <header className="page-head">
        <h1>Browse the records</h1>
        <p>Every registered deal and lease behind the figures, plus the projects, buildings and areas they belong to.</p>
      </header>

      <div>
        <Segments
          label="Kind of record"
          value={listing.entity}
          options={LISTING_ENTITIES.map((id) => ({ value: id, label: ENTITIES[id].label }))}
          onChange={(next: ListingEntity) => dispatch({ type: "listing/setEntity", entity: next })}
        />
      </div>

      <FilterBar
        // Remounted per kind, so "more filters" and half-typed text never carry over.
        key={listing.entity}
        entity={entity}
        filters={listing.filters}
        onSetFilter={setFilter}
        onClear={() => dispatch({ type: "listing/clearFilters" })}
      />

      {missing ? (
        <Note tone="warn">
          {entity.label} needs at least one of: {missingLabels.join(", ")}. There are too many to list without one.
        </Note>
      ) : error ? (
        <ErrorNote error={error} onPickArea={(areaId) => setFilter("area_id", areaId)} />
      ) : isLoading ? (
        <Spinner label={`Loading ${entity.label.toLowerCase()}…`} />
      ) : !data || data.items.length === 0 ? (
        <EmptyState title="Nothing matches these filters" hint="Try a longer period, or clear a filter." />
      ) : (
        <section className="stack">
          <div className="row">
            <span className="faint">Select a heading to sort the rows on this page.</span>
            <span className="spacer" />
            {isFetching ? <Spinner /> : null}
            <ColumnPicker
              entity={entity}
              columns={listing.columns}
              onChange={(columns) => dispatch({ type: "listing/setColumns", columns })}
            />
          </div>
          <ListingTable
            columns={visibleColumns}
            rows={data.items}
            sort={listing.sort}
            onSortChange={(sort) => dispatch({ type: "listing/setSort", sort })}
          />
          <Pagination
            offset={listing.offset}
            limit={listing.limit}
            rowCount={data.items.length}
            total={data.total}
            hasTotal={entity.hasTotal}
            hasMore={data.has_more}
            onPageChange={(offset) => dispatch({ type: "listing/setPage", offset })}
            onLimitChange={(limit) => dispatch({ type: "listing/setLimit", limit })}
          />
        </section>
      )}
    </div>
  );
}
