import { describe, expect, it } from "vitest";
import { colorForEntity } from "./entityColor";

describe("colorForEntity", () => {
  it("is stable for a given id across calls", () => {
    expect(colorForEntity(7)).toBe(colorForEntity(7));
  });

  it("gives different entities visually distinct colours", () => {
    expect(colorForEntity(1)).not.toBe(colorForEntity(2));
  });

  it("handles ids beyond the palette length by wrapping, not throwing", () => {
    expect(() => colorForEntity(999)).not.toThrow();
  });
});
