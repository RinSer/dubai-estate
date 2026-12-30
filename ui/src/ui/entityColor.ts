/**
 * One colour per compared place, used by its chip, its line and its row.
 *
 * Eight validated hues, defined for both themes as `--series-1` to
 * `--series-8` in theme.css. The order is what keeps neighbouring lines apart
 * for colour-blind readers, so places take slots in order. A place keeps its
 * slot while it is being compared: removing one never recolours the others.
 */
export const MAX_COLORS = 8;

const slots = new Map<number, number>();

/** Tell the palette which places are on screen, in the order they were picked. */
export function assignEntityColors(ids: number[]): void {
  for (const id of [...slots.keys()]) if (!ids.includes(id)) slots.delete(id);
  for (const id of ids) {
    if (slots.has(id)) continue;
    const taken = new Set(slots.values());
    let slot = 0;
    while (taken.has(slot)) slot += 1;
    slots.set(id, slot);
  }
}

export function colorForEntity(entityId: number): string {
  return `var(--series-${((slots.get(entityId) ?? 0) % MAX_COLORS) + 1})`;
}
