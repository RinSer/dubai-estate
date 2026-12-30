/** Presentation metadata for the five dashboard metrics — labels, units, formatting. */

import { formatCompact, formatInt, formatPct } from "../../ui/format";
import type { DashboardMetric, DashboardTransform } from "../../core/viewstate";

export const METRIC_LABELS: Record<DashboardMetric, string> = {
  sale_median_price_m2: "Price",
  rent_median_annual_m2: "Rent",
  gross_yield_pct: "Yield",
  sale_cnt: "Number of sales",
  rent_cnt: "Number of leases",
};

export const METRIC_UNITS: Record<DashboardMetric, string> = {
  sale_median_price_m2: "AED per m²",
  rent_median_annual_m2: "AED per m² a year",
  gross_yield_pct: "of the price a year, before costs",
  sale_cnt: "sales a month",
  rent_cnt: "leases a month",
};

/** What the sample behind each metric is made of. */
export const METRIC_NOUN: Record<DashboardMetric, string> = {
  sale_median_price_m2: "sales",
  rent_median_annual_m2: "leases",
  gross_yield_pct: "records",
  sale_cnt: "sales",
  rent_cnt: "leases",
};

export const TRANSFORM_LABELS: Record<DashboardTransform, string> = {
  level: "Actual figures",
  yoy_pct: "Change in a year",
  mom_pct: "Change in a month",
};

/** A figure in full, for reading: 24,201, not 24.2k. */
export function formatMetricLevel(metric: DashboardMetric, v: number | null): string {
  if (v === null) return "–";
  return metric === "gross_yield_pct" ? formatPct(v) : formatInt(v);
}

/** Full figures for the tooltip and the table, whatever the chart is showing. */
export function figureFormat(metric: DashboardMetric, transform: DashboardTransform): (v: number) => string {
  return transform === "level" ? (v) => formatMetricLevel(metric, v) : (v) => formatPct(v);
}

/** Axis ticks are the one place where a short form reads better. */
export function axisTickFormat(metric: DashboardMetric, transform: DashboardTransform): (v: number) => string {
  return transform !== "level" || metric === "gross_yield_pct" ? (v) => formatPct(v) : (v) => formatCompact(v);
}
