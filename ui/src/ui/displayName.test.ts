import { describe, expect, it } from "vitest";
import { displayName } from "./displayName";

describe("displayName", () => {
  it.each([
    ["AL FURJAN", "Al Furjan"],
    ["JUMEIRAH VILLAGE CIRCLE", "Jumeirah Village Circle"],
    ["DUBAI HEALTHCARE CITY - PHASE 2", "Dubai Healthcare City - Phase 2"],
    ["ME'AISEM SECOND", "Me'aisem Second"],
    ["ARABIAN RANCHES II", "Arabian Ranches II"],
    ["MBR DISTRICT 1", "MBR District 1"],
    ["DAMAC HILLS", "DAMAC Hills"],
  ])("%s becomes %s", (raw, shown) => expect(displayName(raw)).toBe(shown));

  it("leaves mixed-case and Arabic names as they are", () => {
    expect(displayName("Burj Residences")).toBe("Burj Residences");
    expect(displayName("أخرى")).toBe("أخرى");
    expect(displayName(null)).toBe("");
  });
});
