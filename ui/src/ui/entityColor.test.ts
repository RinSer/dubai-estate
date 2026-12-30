import { beforeEach, describe, expect, it } from "vitest";
import { assignEntityColors, colorForEntity } from "./entityColor";

beforeEach(() => assignEntityColors([]));

describe("entity colours", () => {
  it("gives compared places different colours, even when their ids are 8 apart", () => {
    assignEntityColors([5, 13, 21]);
    expect(new Set([5, 13, 21].map(colorForEntity)).size).toBe(3);
  });

  it("keeps a place's colour when another is removed or added", () => {
    assignEntityColors([1, 2, 3]);
    const before = colorForEntity(3);
    assignEntityColors([2, 3]);
    expect(colorForEntity(3)).toBe(before);
    assignEntityColors([2, 3, 9]);
    expect(colorForEntity(3)).toBe(before);
    expect(colorForEntity(9)).not.toBe(before);
  });

  it("wraps past the eighth colour instead of failing", () => {
    const ids = Array.from({ length: 10 }, (_, i) => i + 1);
    assignEntityColors(ids);
    expect(colorForEntity(9)).toBe(colorForEntity(1));
  });
});
