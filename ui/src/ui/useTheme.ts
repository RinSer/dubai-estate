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
 */

import { useCallback, useEffect, useState } from "react";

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

export interface ThemeControl {
  preference: ThemePreference;
  resolved: ResolvedTheme;
  setPreference: (pref: ThemePreference) => void;
  /** Cycles light -> dark -> system, for a single header button. */
  cycle: () => void;
}

export function useTheme(): ThemeControl {
  const [preference, setPreferenceState] = useState<ThemePreference>(readStoredPreference);
  const [prefersDark, setPrefersDark] = useState<boolean>(systemPrefersDark);

  // Follow the OS while the preference is "system". The listener is always
  // attached rather than conditionally on preference === "system": switching
  // away and back would otherwise miss an OS change made in between, and
  // tracking the flag costs nothing when it is unused.
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(DARK_QUERY);
    const onChange = (e: MediaQueryListEvent) => setPrefersDark(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const resolved = resolveTheme(preference, prefersDark);

  useEffect(() => {
    applyTheme(resolved);
  }, [resolved]);

  const setPreference = useCallback((pref: ThemePreference) => {
    storePreference(pref);
    setPreferenceState(pref);
  }, []);

  const cycle = useCallback(() => {
    setPreferenceState((current) => {
      const next =
        THEME_PREFERENCES[(THEME_PREFERENCES.indexOf(current) + 1) % THEME_PREFERENCES.length];
      storePreference(next);
      return next;
    });
  }, []);

  return { preference, resolved, setPreference, cycle };
}
