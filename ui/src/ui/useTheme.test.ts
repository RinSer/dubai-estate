import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyTheme,
  readStoredPreference,
  resolveTheme,
  systemPrefersDark,
  THEME_STORAGE_KEY,
  useTheme,
  useThemeStore,
} from "./useTheme";

/**
 * jsdom's matchMedia is stubbed globally in test/setup.ts with `matches: false`
 * and no-op listeners. These tests replace it per-case with a controllable
 * fake, so "system" tracking can actually be exercised rather than assumed.
 */
function stubMatchMedia(matches: boolean) {
  const listeners = new Set<(e: MediaQueryListEvent) => void>();
  const mq = {
    matches,
    media: "(prefers-color-scheme: dark)",
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: (_: string, fn: (e: MediaQueryListEvent) => void) => listeners.add(fn),
    removeEventListener: (_: string, fn: (e: MediaQueryListEvent) => void) => listeners.delete(fn),
    dispatchEvent: () => false,
  };
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => mq),
  );
  return {
    /** Simulate the OS flipping to the given scheme. */
    emit(next: boolean) {
      mq.matches = next;
      for (const fn of listeners) fn({ matches: next } as MediaQueryListEvent);
    },
  };
}

afterEach(() => {
  document.documentElement.removeAttribute("data-theme");
  // Restore the default matchMedia FIRST — systemPrefersDark() below must
  // reflect it, not whatever this test stubbed in.
  vi.unstubAllGlobals();
  localStorage.clear();
  // useThemeStore (useTheme.ts) is a module-level singleton now, unlike the
  // plain useState it replaced — it persists across every `it()` in this
  // file unless explicitly reset, exactly like core/store.ts's useStore and
  // its own test file's identical setState(...) reset pattern.
  useThemeStore.setState({ preference: readStoredPreference(), prefersDark: systemPrefersDark() });
});

describe("resolveTheme", () => {
  it("passes an explicit preference through regardless of the OS", () => {
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
  });

  it("follows the OS only for 'system'", () => {
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
  });
});

describe("readStoredPreference", () => {
  it("defaults to system when nothing is stored", () => {
    expect(readStoredPreference()).toBe("system");
  });

  it("reads a stored concrete value", () => {
    localStorage.setItem(THEME_STORAGE_KEY, "dark");
    expect(readStoredPreference()).toBe("dark");
  });

  it("treats a junk stored value as system rather than trusting it", () => {
    localStorage.setItem(THEME_STORAGE_KEY, "chartreuse");
    expect(readStoredPreference()).toBe("system");
  });
});

describe("applyTheme", () => {
  it("writes data-theme onto the root element", () => {
    applyTheme("dark");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    applyTheme("light");
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
  });
});

describe("useTheme", () => {
  it("applies the resolved theme to the document on mount", () => {
    stubMatchMedia(true);
    renderHook(() => useTheme());
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  });

  it("cycles light -> dark -> system and persists the choice", () => {
    stubMatchMedia(false);
    const { result } = renderHook(() => useTheme());
    expect(result.current.preference).toBe("system");

    act(() => result.current.cycle());
    expect(result.current.preference).toBe("light");
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("light");

    act(() => result.current.cycle());
    expect(result.current.preference).toBe("dark");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");

    act(() => result.current.cycle());
    expect(result.current.preference).toBe("system");
    // "system" is stored as absence, so the pre-paint script in index.html
    // only ever has to understand "light"/"dark".
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();
  });

  it("an explicit light choice beats a dark OS — the whole reason data-theme exists", () => {
    stubMatchMedia(true);
    const { result } = renderHook(() => useTheme());
    expect(result.current.resolved).toBe("dark");

    act(() => result.current.setPreference("light"));
    expect(result.current.resolved).toBe("light");
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
  });

  it("keeps following the OS after 'system' is chosen, not just at mount", () => {
    const mq = stubMatchMedia(false);
    const { result } = renderHook(() => useTheme());
    expect(result.current.resolved).toBe("light");

    act(() => mq.emit(true));
    expect(result.current.resolved).toBe("dark");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  });

  it("ignores OS changes once an explicit preference is set", () => {
    const mq = stubMatchMedia(false);
    const { result } = renderHook(() => useTheme());
    act(() => result.current.setPreference("light"));

    act(() => mq.emit(true));
    expect(result.current.resolved).toBe("light");
  });

  it("a change through one useTheme() instance is visible to another, without a reload — the exact bug report", () => {
    // Regression guard: useTheme() used to be plain component-local
    // useState, so App.tsx's header toggle and MapView.tsx's basemap picker
    // each held their own independent copy — toggling in the header updated
    // CSS (data-theme is written from whichever instance's effect runs) but
    // MapView's own `resolved` never changed, so the map's basemap silently
    // stayed on the old theme until a full page reload remounted it. Two
    // hook instances here stand in for those two real call sites.
    stubMatchMedia(false);
    const header = renderHook(() => useTheme());
    const map = renderHook(() => useTheme());
    expect(header.result.current.resolved).toBe("light");
    expect(map.result.current.resolved).toBe("light");

    act(() => header.result.current.setPreference("dark"));

    expect(header.result.current.resolved).toBe("dark");
    expect(map.result.current.resolved).toBe("dark"); // <- this is what silently stayed stale
  });
});
