/**
 * Dubai as a skyline of its own prices: one tower per area, west to east, as
 * tall as what homes there sell for. Real data, from the same request the map
 * makes.
 *
 * A native range input lies over the drawing, so one control gives pointer,
 * touch and arrow keys, and screen readers hear each area and its price.
 */

import { useMemo, useState } from "react";
import { useStore } from "../../core/store";
import { defaultViewState } from "../../core/viewstate";
import { displayName } from "../../ui/displayName";
import { formatMoney } from "../../ui/format";
import { useAreasGeo } from "../map/queries";
import { boundsForFeatures, buildColorScale, colorForValue, metricValue } from "../map/styling";
import type { AreaFeature } from "../map/types";

/** Below this many sales, one unusual deal would decide how tall a tower is. */
const MIN_SALES = 5;

export interface Tower {
  id: number;
  name: string;
  price: number;
}

/** Areas that have a price, ordered from west to east. */
export function towersFrom(features: AreaFeature[]): Tower[] {
  return features
    .flatMap((f) => {
      const price = metricValue(f.properties, "sales");
      const bounds = boundsForFeatures([f]);
      if (price === null || !bounds) return [];
      const lng = (bounds[0][0] + bounds[1][0]) / 2;
      return [{ id: f.properties.area_id, name: displayName(f.properties.name_en), price, lng }];
    })
    .sort((a, b) => a.lng - b.lng)
    .map(({ id, name, price }) => ({ id, name, price }));
}

export function Skyline() {
  const dispatch = useStore((s) => s.dispatch);
  const { data } = useAreasGeo({ ...defaultViewState().map, minSample: MIN_SALES });
  const towers = useMemo(() => towersFrom(data?.features ?? []), [data]);
  const [picked, setPicked] = useState<number | null>(null);

  if (towers.length < 2) return <div className="skyline-space" />;

  const prices = towers.map((t) => t.price);
  const top = Math.max(...prices);
  const scale = buildColorScale(prices);
  // Opens on Dubai Marina, a name most visitors know, or on the tallest tower.
  const known = towers.findIndex((t) => t.name === "Dubai Marina");
  const index = Math.min(picked ?? (known >= 0 ? known : prices.indexOf(top)), towers.length - 1);
  const tower = towers[index];

  function pointAt(e: React.PointerEvent<HTMLElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    const i = Math.floor(((e.clientX - box.left) / box.width) * towers.length);
    setPicked(Math.max(0, Math.min(towers.length - 1, i)));
  }

  return (
    <figure className="skyline">
      <div className="skyline-readout" aria-live="polite">
        <span>
          <strong>{tower.name}</strong> homes sell for about {formatMoney(tower.price)} AED per m²
        </span>
        <button
          type="button"
          className="btn sm"
          onClick={() => {
            const fresh = defaultViewState();
            dispatch({ type: "replace", state: { ...fresh, map: { ...fresh.map, selectedAreaId: tower.id } } });
          }}
        >
          Show on the map
        </button>
      </div>
      <div className="skyline-towers" onPointerMove={pointAt} onPointerDown={pointAt}>
        {towers.map((t, i) => (
          <span
            key={t.id}
            className={i === index ? "on" : undefined}
            style={{ height: `${Math.max(2, (t.price / top) * 100)}%`, background: colorForValue(scale, t.price) }}
          />
        ))}
        <input
          type="range"
          aria-label="Area, from west to east"
          aria-valuetext={`${tower.name}, ${formatMoney(tower.price)} dirhams per square metre`}
          min={0}
          max={towers.length - 1}
          value={index}
          onChange={(e) => setPicked(Number(e.target.value))}
        />
      </div>
      <figcaption>
        <span>West</span>
        <span>Each tower is an area, as tall as its latest monthly price</span>
        <span>East</span>
      </figcaption>
    </figure>
  );
}
