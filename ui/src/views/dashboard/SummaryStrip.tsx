/** The latest figure for each compared place, with its yearly change and what it rests on. */

import type { DashboardMetric } from "../../core/viewstate";
import { SampleSize } from "../../ui/components";
import { displayName } from "../../ui/displayName";
import { colorForEntity } from "../../ui/entityColor";
import { formatMonth, formatPct } from "../../ui/format";
import { formatMetricLevel, METRIC_NOUN, METRIC_UNITS } from "./metricMeta";
import type { EntitySeries } from "./transforms";

function YearChange({ pct }: { pct: number | null }) {
  if (pct === null) return <span className="faint">No figure for a year earlier</span>;
  return (
    <span>
      {pct > 0 ? "+" : ""}
      {formatPct(pct)} in a year
    </span>
  );
}

export function SummaryStrip({ series, metric }: { series: EntitySeries[]; metric: DashboardMetric }) {
  if (series.length === 0) return null;
  return (
    <ul className="latest">
      {series.map((s) => (
        <li key={s.entityId}>
          <span className="latest-name">
            <span className="chip-swatch" style={{ background: colorForEntity(s.entityId) }} />
            {displayName(s.name)}
          </span>
          {s.latestValue === null ? (
            <span className="muted">No data</span>
          ) : (
            <>
              <span>
                <span className="latest-value">{formatMetricLevel(metric, s.latestValue)}</span>{" "}
                <span className="muted">{METRIC_UNITS[metric]}</span>
              </span>
              <YearChange pct={s.yoyChangePct} />
              <span className="row">
                {s.latestMonth ? <span className="muted">{formatMonth(s.latestMonth)}</span> : null}
                <SampleSize n={s.sampleSize} noun={METRIC_NOUN[metric]} />
              </span>
            </>
          )}
        </li>
      ))}
    </ul>
  );
}
