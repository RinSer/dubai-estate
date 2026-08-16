/**
 * A stable colour per entity id, for anywhere several entities are compared
 * side by side and need a consistent visual identity (dashboard chart lines,
 * the map's Selection filter chips).
 *
 * Fixed categorical palette rather than CSS custom properties: the dashboard
 * chart writes `stroke` as an SVG presentation attribute, and colour must stay
 * legible on both the light and dark `--surface` backgrounds (theme.css)
 * without a re-render on theme change. Colour is keyed by entity id, not by
 * array position, so removing and re-adding an entity — or reordering the
 * selection — never reshuffles which colour belongs to which line/chip.
 */
const PALETTE = [
  "#2f6fed",
  "#e0623d",
  "#2ea87a",
  "#a85d14",
  "#7b5ec7",
  "#c2377b",
  "#1d8fa5",
  "#8a8f00",
];

export function colorForEntity(entityId: number): string {
  const idx = ((entityId % PALETTE.length) + PALETTE.length) % PALETTE.length;
  return PALETTE[idx];
}
