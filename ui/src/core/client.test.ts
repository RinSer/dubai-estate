import { describe, expect, it, vi } from "vitest";
import { ApiError, apiGet, toQueryString } from "./client";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("toQueryString", () => {
  it("omits null, undefined and empty values", () => {
    expect(toQueryString({ a: 1, b: null, c: undefined, d: "", e: false })).toBe("?a=1&e=false");
  });

  it("returns an empty string when nothing is set", () => {
    expect(toQueryString({ a: null })).toBe("");
  });
});

describe("apiGet", () => {
  it("asks the API under /api and sends no credentials", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ items: [] }));
    vi.stubGlobal("fetch", fetchMock);

    await apiGet("/dimensions/areas", { limit: 5 });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/dimensions/areas?limit=5");
    expect((init.headers as Headers).has("Authorization")).toBe(false);
  });

  it("surfaces the API's own error envelope, including ambiguity candidates", async () => {
    // The area-code migration means an old code can have several successors;
    // the UI needs the candidate list to let the user pick, so it must survive
    // error handling rather than being flattened to a message string.
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse(
          {
            error: "ambiguous_entity",
            message: "Area 20 was subdivided into 4 current areas",
            old_area_id: 20,
            candidates: [
              { id: 292, dld_area_code: "C-44", name_en: "DUBAI MARINA" },
              { id: 374, dld_area_code: "C-74", name_en: "JUMEIRAH BEACH RESIDENCE" },
            ],
          },
          422,
        ),
      ),
    );

    const err = (await apiGet("/facts/transactions", { area_id: 20 }).catch((e) => e)) as ApiError;
    expect(err).toBeInstanceOf(ApiError);
    expect(err.code).toBe("ambiguous_entity");
    expect(err.status).toBe(422);
    expect(err.ambiguousCandidates).toHaveLength(2);
    expect(err.ambiguousCandidates[0].name_en).toBe("DUBAI MARINA");
  });

  it("reads FastAPI's validation envelope", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse({ detail: [{ msg: "Input should be <= 200", loc: ["query", "limit"] }] }, 422),
      ),
    );
    const err = (await apiGet("/dimensions/areas", { limit: 999 }).catch((e) => e)) as ApiError;
    expect(err.message).toContain("Input should be <= 200");
    expect(err.message).toContain("query.limit");
  });
});
