/**
 * The comparison chart. One Plot.line per place, month on x.
 *
 * Plot needs a real DOM to measure text and lay out axes, so this renders into
 * a ref: build the plot, append it, and remove it on cleanup, or every
 * re-render would stack another chart on the last.
 *
 * The same figures are offered as a table underneath, so nothing depends on
 * telling colours apart or on a pointer.
 */

import * as Plot from "@observablehq/plot";
import { useEffect, useRef, useState } from "react";
import type { DashboardMetric, DashboardTransform } from "../../core/viewstate";
import { Note } from "../../ui/components";
import { displayName } from "../../ui/displayName";
import { colorForEntity } from "../../ui/entityColor";
import { formatMonth } from "../../ui/format";
import { axisTickFormat, figureFormat, METRIC_LABELS, METRIC_UNITS, TRANSFORM_LABELS } from "./metricMeta";
import type { EntitySeries } from "./transforms";

function yLabel(metric: DashboardMetric, transform: DashboardTransform): string {
  return transform === "level"
    ? `${METRIC_LABELS[metric]}, ${METRIC_UNITS[metric]}`
    : `${METRIC_LABELS[metric]}: ${TRANSFORM_LABELS[transform].toLowerCase()}`;
}

interface ChartPoint {
  date: Date;
  value: number;
  name: string;
}

function FiguresTable({
  series,
  format,
}: {
  series: EntitySeries[];
  format: (v: number) => string;
}) {
  const months = [...new Set(series.flatMap((s) => s.points.map((p) => p.month)))].sort().reverse();
  const byMonth = series.map((s) => new Map(s.points.map((p) => [p.month, p.value])));
  return (
    <div className="table-wrap compare-table">
      <table className="data">
        <thead>
          <tr>
            <th style={{ padding: "9px 14px 9px 0" }}>Month</th>
            {series.map((s) => (
              <th key={s.entityId} className="num" style={{ padding: "9px 14px 9px 0" }}>
                {displayName(s.name)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {months.map((m) => (
            <tr key={m}>
              <td>{formatMonth(m)}</td>
              {byMonth.map((values, i) => {
                const v = values.get(m);
                return (
                  <td key={series[i].entityId} className="num">
                    {v === null || v === undefined ? "–" : format(v)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function TimeSeriesChart({
  series,
  metric,
  transform,
}: {
  series: EntitySeries[];
  metric: DashboardMetric;
  transform: DashboardTransform;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  const [tableOpen, setTableOpen] = useState(false);

  // Keep the plot's pixel width in step with its container.
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w) setWidth(Math.max(280, Math.round(w)));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const tickFormat = axisTickFormat(metric, transform);
    const figure = figureFormat(metric, transform);
    const drawn = series.filter((s) => s.points.length > 0);
    const lines = drawn.map((s) =>
      Plot.line(s.points, {
        x: (p) => new Date(p.month),
        y: "value",
        stroke: colorForEntity(s.entityId),
        strokeWidth: 2,
        // Plot breaks the line wherever the value is null: a month without
        // records must look like a gap, not like a slope.
        curve: "linear",
      }),
    );
    const points: ChartPoint[] = drawn.flatMap((s) =>
      s.points.flatMap((p) =>
        p.value === null ? [] : [{ date: new Date(p.month), value: p.value, name: displayName(s.name) }],
      ),
    );

    const marks: Plot.Markish[] = [];
    if (transform !== "level") marks.push(Plot.ruleY([0], { stroke: "var(--edge-strong)" }));
    marks.push(
      Plot.ruleX(points, Plot.pointerX({ x: "date", py: "value", stroke: "var(--edge-strong)" })),
      ...lines,
      Plot.tip(
        points,
        Plot.pointer({
          x: "date",
          y: "value",
          title: (p: ChartPoint) => `${p.name}\n${formatMonth(p.date.toISOString())}\n${figure(p.value)}`,
          stroke: "var(--edge-strong)",
          fontSize: 13,
        }),
      ),
    );

    const plot = Plot.plot({
      width,
      height: 380,
      marginLeft: 56,
      marginTop: 30,
      style: { fontSize: "12px", background: "transparent" },
      x: { type: "utc", label: null, tickSize: 0, ticks: Math.max(3, Math.round(width / 110)) },
      y: { label: yLabel(metric, transform), labelArrow: false, tickFormat, grid: true, tickSize: 0, ticks: 5 },
      marks,
    });

    el.replaceChildren(plot);
    return () => {
      plot.remove();
    };
  }, [series, metric, transform, width]);

  const hasAnyData = series.some((s) => s.points.some((p) => p.value !== null));

  return (
    <div>
      <div ref={containerRef} className="compare-chart" />
      {hasAnyData ? (
        <>
          <button type="button" className="btn subtle sm" aria-expanded={tableOpen} onClick={() => setTableOpen((v) => !v)}>
            {tableOpen ? "Hide the table" : "Show as a table"}
          </button>
          {tableOpen ? <FiguresTable series={series} format={figureFormat(metric, transform)} /> : null}
        </>
      ) : (
        <Note tone="info">Nothing matches these filters. Try a longer period or another property type.</Note>
      )}
    </div>
  );
}
