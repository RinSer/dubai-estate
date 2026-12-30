/**
 * The API client: one fetch wrapper with typed errors.
 *
 * There is no login. Everything the API serves comes from public records, so
 * requests carry no credentials (docs/API_DESIGN.md §5).
 *
 * Base URL is relative (`/api`) so the browser is always same-origin: in
 * development Vite proxies that prefix to the API (vite.config.ts), in
 * production nginx already serves the same path. That avoids CORS entirely
 * and means no build-time URL baked into the bundle.
 */

export const API_BASE = "/api";

/**
 * A structured API failure. The server's own error envelope
 * (`{error, message, ...}`) is preserved rather than flattened to a string,
 * because several of its fields are genuinely useful to render — most notably
 * `candidates` on an ambiguous-area error, which lists exactly which areas the
 * caller should pick between (docs/AREA_CODE_MIGRATION_ANALYSIS.md).
 */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly body: Record<string, unknown> | null;

  constructor(status: number, message: string, code: string | null, body: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.body = (body ?? null) as Record<string, unknown> | null;
  }

  /** An old area code that DLD split into several — the user must choose one. */
  get ambiguousCandidates(): { id: number; name_en: string; dld_area_code: string | null }[] {
    if (this.code !== "ambiguous_entity") return [];
    const c = this.body?.candidates;
    return Array.isArray(c) ? c : [];
  }
}

export type QueryValue = string | number | boolean | null | undefined;

/** Drops null/undefined/"" so absent filters never become `?x=` noise. */
export function toQueryString(params: Record<string, QueryValue>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === null || v === undefined || v === "") continue;
    sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : "";
}

async function parseBody(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function errorFrom(status: number, body: unknown): ApiError {
  if (body && typeof body === "object") {
    const b = body as Record<string, unknown>;
    // The API's own envelope: {error: "ambiguous_entity", message: "..."}.
    if (typeof b.message === "string") {
      return new ApiError(status, b.message, (b.error as string) ?? null, b);
    }
    // FastAPI's validation envelope: {detail: [...] | "..."}.
    if (typeof b.detail === "string") {
      return new ApiError(status, b.detail, null, b);
    }
    if (Array.isArray(b.detail)) {
      const first = b.detail[0] as { msg?: string; loc?: unknown[] } | undefined;
      const where = Array.isArray(first?.loc) ? ` (${first.loc.join(".")})` : "";
      return new ApiError(status, `${first?.msg ?? "Invalid request"}${where}`, null, b);
    }
  }
  return new ApiError(status, `Request failed with status ${status}`, null, body);
}

export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("Accept", "application/json");
  const res = await fetch(`${API_BASE}${path}`, { ...init, headers });
  const body = await parseBody(res);
  if (!res.ok) throw errorFrom(res.status, body);
  return body as T;
}

export function apiGet<T>(path: string, params: Record<string, QueryValue> = {}): Promise<T> {
  return apiFetch<T>(`${path}${toQueryString(params)}`);
}
