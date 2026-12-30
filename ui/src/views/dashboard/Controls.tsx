/** What the chart shows: the measure first, then period and kind of change, then the rest. */

import { useUsages } from "../../core/queries";
import type { Action } from "../../core/reducer";
import {
  DASHBOARD_METRICS,
  DASHBOARD_TRANSFORMS,
  type DashboardState,
  monthsBack,
} from "../../core/viewstate";
import { CollapseToggle, DateField, Field, Segments, useCollapse, UsageField } from "../../ui/components";
import { METRIC_LABELS, TRANSFORM_LABELS } from "./metricMeta";

type Period = "3" | "10" | "all";

const PERIODS: { value: Period; label: string }[] = [
  { value: "3", label: "3 years" },
  { value: "10", label: "10 years" },
  { value: "all", label: "All" },
];

function startOf(period: Period): string | null {
  return period === "all" ? null : monthsBack(Number(period) * 12);
}

export function Controls({
  state,
  dispatch,
}: {
  state: DashboardState;
  dispatch: (action: Action) => void;
}) {
  const usages = useUsages();
  const [moreOpen, toggleMore] = useCollapse(false);

  function set(patch: Partial<DashboardState>) {
    dispatch({ type: "dashboard/set", patch });
  }

  // Dates typed by hand light up no preset, which is the truth.
  const period =
    state.monthTo === null ? (PERIODS.find((p) => startOf(p.value) === state.monthFrom)?.value ?? null) : null;

  return (
    <div className="stack">
      <div>
        <Segments
          label="Measure"
          value={state.metric}
          options={DASHBOARD_METRICS.map((m) => ({ value: m, label: METRIC_LABELS[m] }))}
          onChange={(metric) => set({ metric })}
        />
      </div>
      <div className="toolbar">
        <Field label="Period">
          <Segments
            label="Period"
            value={period}
            options={PERIODS}
            onChange={(p) => set({ monthFrom: startOf(p), monthTo: null })}
          />
        </Field>
        <Field label="Show">
          <select
            value={state.transform}
            onChange={(e) => set({ transform: e.target.value as DashboardState["transform"] })}
          >
            {DASHBOARD_TRANSFORMS.map((t) => (
              <option key={t} value={t}>
                {TRANSFORM_LABELS[t]}
              </option>
            ))}
          </select>
        </Field>
        <UsageField value={state.usage} usages={usages.data} onChange={(usage) => set({ usage })} />
        <CollapseToggle open={moreOpen} onClick={toggleMore} label="more filters" />
      </div>

      {moreOpen ? (
        <div className="toolbar">
          <DateField label="From" value={state.monthFrom} onChange={(monthFrom) => set({ monthFrom })} />
          <DateField label="To" value={state.monthTo} onChange={(monthTo) => set({ monthTo })} />
          <Field label="Fewest records" help="Leave out months with fewer sales or leases than this.">
            <input
              type="number"
              min={0}
              value={state.minSample ?? ""}
              onChange={(e) => set({ minSample: e.target.value === "" ? null : Number(e.target.value) })}
              style={{ width: 110 }}
            />
          </Field>
          <label className="row dashboard-check">
            <input
              type="checkbox"
              checked={state.includeFuture}
              onChange={(e) => set({ includeFuture: e.target.checked })}
            />
            Include leases that start in the future
          </label>
        </div>
      ) : null}
    </div>
  );
}
