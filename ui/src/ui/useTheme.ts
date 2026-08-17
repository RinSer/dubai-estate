/**
 * Theme preference: light / dark / system.
 *
 * Deliberately NOT part of ViewState. ViewState is "what the UI is showing"
 * and every field in it rides in the shared URL (core/viewstate.ts) — a link
 * you send a colleague must not force your colour scheme onto their screen.
 * Theme is device chrome, the same category as whether a panel is folded
 * (`useCollapse`), so it lives in localStorage and nowhere else.
 *
 * Two values, not one:
 *   - the PREFERENCE ("light" | "dark" | "system") is what the user picked and
 *     what is persisted;
 *   - the RESOLVED theme ("light" | "dark") is what is actually painted, and is
 *     what gets written to `data-theme` and handed to the map's basemap picker.
 *
 * Keeping them separate is what makes "system" keep tracking the OS after the
 * choice is made, rather than freezing at whatever the OS happened to be when
 * the user selected it.
 *
 * A zustand store, not local `useState` — this used to be plain component
 * state, which meant every caller (App.tsx's header toggle, MapView.tsx's
 * basemap picker) got its OWN independent copy with no way to learn about a
 * change made through a different instance. Toggling the theme updated the
 * header (and, via `applyTheme`'s `data-theme` attribute, every CSS-driven
 * part of the app) immediately, but the map's own `useTheme()` call never
 * re-rendered — its basemap stayed on the old theme until a full page reload
 * remounted it with a fresh read. One shared store, mirroring `core/store.ts`'s
 * existing pattern, is what makes every consumer observe the same state.
 */

import { useEffect } from "react";
import { create } from "zustand";

/** Must match the literal in index.html's pre-paint script. */
export const THEME_STORAGE_KEY = "dxb.theme";

export const THEME_PREFERENCES = ["light", "dark", "system"] as const;
export type ThemePreference = (typeof THEME_PREFERENCES)[number];
export type ResolvedTheme = "light" | "dark";

const DARK_QUERY = "(prefers-color-scheme: dark)";

/** Storage can throw outright (Safari private mode), so every access is guarded
 * — a browser that refuses localStorage should still render the app. */
export function readStoredPreference(): ThemePreference {
  try {
    const raw = localStorage.getItem(THEME_STORAGE_KEY);
    return raw === "light" || raw === "dark" ? raw : "system";
  } catch {
    return "system";
  }
}

function storePreference(pref: ThemePreference): void {
  try {
    // "system" is stored as absence, not as the string "system": that way a
    // user who never touched the control and a user who explicitly chose
    // "system" behave identically, and the pre-paint script in index.html
    // only has to understand two concrete values.
    if (pref === "system") localStorage.removeItem(THEME_STORAGE_KEY);
    else localStorage.setItem(THEME_STORAGE_KEY, pref);
  } catch {
    /* non-fatal: the theme still applies for this session */
  }
}

export function systemPrefersDark(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia(DARK_QUERY).matches;
}

export function resolveTheme(pref: ThemePreference, prefersDark: boolean): ResolvedTheme {
  if (pref === "system") return prefersDark ? "dark" : "light";
  return pref;
}

export function applyTheme(resolved: ResolvedTheme): void {
  document.documentElement.setAttribute("data-theme", resolved);
}

interface ThemeStoreState {
  preference: ThemePreference;
  prefersDark: boolean;
  setPreference: (pref: ThemePreference) => void;
  setPrefersDark: (v: boolean) => void;
  /** Cycles light -> dark -> system, for a single header button. */
  cycle: () => void;
}

/** Exported (not just an internal const) so tests can reset it between
 * cases — a module-level store persists across every `it()` in a file,
 * unlike the plain `useState` this replaced, which was fresh on every
 * mount. Mirrors `core/store.ts`'s own store, and its test file's identical
 * `useStore.setState(...)` reset pattern. */
export const useThemeStore = create<ThemeStoreState>((set, get) => ({
  preference: readStoredPreference(),
  prefersDark: systemPrefersDark(),
  setPreference: (pref) => {
    storePreference(pref);
    set({ preference: pref });
  },
  setPrefersDark: (v) => set({ prefersDark: v }),
  cycle: () => {
    const next =
      THEME_PREFERENCES[(THEME_PREFERENCES.indexOf(get().preference) + 1) % THEME_PREFERENCES.length];
    storePreference(next);
    set({ preference: next });
  },
}));

export interface ThemeControl {
  preference: ThemePreference;
  resolved: ResolvedTheme;
  setPreference: (pref: ThemePreference) => void;
  cycle: () => void;
}

export function useTheme(): ThemeControl {
  const preference = useThemeStore((s) => s.preference);
  const prefersDark = useThemeStore((s) => s.prefersDark);
  const setPreference = useThemeStore((s) => s.setPreference);
  const cycle = useThemeStore((s) => s.cycle);
  const setPrefersDark = useThemeStore((s) => s.setPrefersDark);

  // Follow the OS while the preference is "system". Bound in every mounted
  // instance's own effect (rather than once, module-level) so each one
  // re-reads `window.matchMedia` fresh at mount time — load-bearing for
  // tests, which stub `matchMedia` per-case after the module has already
  // been imported; a module-level subscription would be permanently glued
  // to whichever `matchMedia` existed at import time. Multiple instances
  // each writing the same freshly-read value to the shared store is
  // redundant but harmless (an idempotent write), and the listener is
  // always attached regardless of the current preference — switching away
  // from "system" and back would otherwise miss an OS change made in
  // between.
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(DARK_QUERY);
    setPrefersDark(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setPrefersDark(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [setPrefersDark]);

  const resolved = resolveTheme(preference, prefersDark);

  useEffect(() => {
    applyTheme(resolved);
  }, [resolved]);

  return { preference, resolved, setPreference, cycle };
}
