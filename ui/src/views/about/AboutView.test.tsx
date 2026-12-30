import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useStore } from "../../core/store";
import { defaultViewState } from "../../core/viewstate";
import type { AreaFeature } from "../map/types";
import { AboutView } from "./AboutView";
import { towersFrom } from "./Skyline";

function area(id: number, name_en: string, lng: number, price: number | string | null) {
  return {
    type: "Feature",
    id,
    geometry: { type: "Point", coordinates: [lng, 25] },
    properties: { area_id: id, name_en, has_boundary: false, sale_median_price_m2: price, sale_cnt: 40 },
  } as unknown as AreaFeature;
}

const AREAS = [area(1, "BUSINESS BAY", 55.27, "24000.00"), area(292, "DUBAI MARINA", 55.14, 21000), area(3, "NO SALES", 55.2, null)];

const COVERAGE = {
  datasets: {
    sale_transactions: { row_count: 1768761, date_from: "1990-01-02T00:00:00+04:00", date_to: "2026-08-17T17:59:50+04:00" },
    rent_contracts: { row_count: 10356863, date_from: "2001-02-15", date_to: "2028-12-01" },
  },
  geo_coverage: { areas_total: 428, areas_with_boundary: 191, projects_total: 3647, projects_with_location: 2860 },
  last_successful_etl_run: { finished_at: "2026-08-18T02:51:31+04:00" },
};

function renderAbout() {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) =>
      Promise.resolve(Response.json(url.includes("/geo/areas") ? { type: "FeatureCollection", features: AREAS } : COVERAGE)),
    ),
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <AboutView />
    </QueryClientProvider>,
  );
}

const view = () => useStore.getState().state;

beforeEach(() => {
  useStore.setState({
    state: { ...defaultViewState(), view: "about" },
    past: [],
    future: [],
    lastPatchError: null,
  });
});

describe("AboutView", () => {
  it("reports the size and freshness of the data from the API", async () => {
    renderAbout();
    expect(await screen.findByText("1,768,761")).toBeInTheDocument();
    expect(screen.getByText("since 1990")).toBeInTheDocument();
    expect(screen.getByText(/Last updated 18 August 2026, with sales up to August 2026/)).toBeInTheDocument();
  });

  it("explains how to connect an AI account, with the link that installs the wallet", () => {
    renderAbout();
    expect(screen.getByRole("heading", { name: "Connect your own AI assistant" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Install AI Wallet/ })).toHaveAttribute(
      "href",
      "https://chromewebstore.google.com/detail/ai-wallet/gkmgamdkmlidbjfmheeghkcjdofdafge",
    );
  });

  it("opens each question's answer already set up, one undo away from here", () => {
    renderAbout();
    fireEvent.click(screen.getByRole("button", { name: "Open the yield map" }));
    expect([view().view, view().map.semantics]).toEqual(["map", "yield"]);
    useStore.getState().undo();
    expect(view().view).toBe("about");

    fireEvent.click(screen.getByRole("button", { name: "Browse home sales" }));
    expect(view().listing.filters).toMatchObject({ txn_group: "Sales", usage: "Residential" });
    expect(view().listing.filters.date_from).toBeTruthy();
  });
});

describe("the skyline", () => {
  it("lines up areas that have a price, from west to east", () => {
    expect(towersFrom(AREAS).map((t) => [t.name, t.price])).toEqual([
      ["Dubai Marina", 21000],
      ["Business Bay", 24000],
    ]);
  });

  it("can be walked with a keyboard and opens the picked area on the map", async () => {
    renderAbout();
    const slider = await screen.findByRole("slider", { name: /west to east/ });
    expect(slider).toHaveAttribute("aria-valuetext", expect.stringContaining("Dubai Marina"));
    fireEvent.change(slider, { target: { value: "1" } });
    expect(slider).toHaveAttribute("aria-valuetext", expect.stringContaining("Business Bay"));
    fireEvent.click(screen.getByRole("button", { name: "Show on the map" }));
    expect(view().view).toBe("map");
    expect(view().map.selectedAreaId).toBe(1);
  });
});
