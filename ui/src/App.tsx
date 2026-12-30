import { lazy, Suspense, useEffect } from "react";
import { AiAssistant } from "./ai/AiAssistant";
import { attachHistoryListener, useStore } from "./core/store";
import { VIEWS, type ViewName } from "./core/viewstate";
import { Spinner } from "./ui/components";
import { useTheme, type ThemePreference } from "./ui/useTheme";

// Split per view. MapLibre and Observable Plot are the two heaviest things in
// the bundle, and someone who only opens a table should not pay to download a
// WebGL mapping engine. Each view arrives on first use instead.
const ListingView = lazy(() =>
  import("./views/listing/ListingView").then((m) => ({ default: m.ListingView })),
);
const DashboardView = lazy(() =>
  import("./views/dashboard/DashboardView").then((m) => ({ default: m.DashboardView })),
);
const MapView = lazy(() =>
  import("./views/map/MapView").then((m) => ({ default: m.MapView })),
);
const AboutView = lazy(() =>
  import("./views/about/AboutView").then((m) => ({ default: m.AboutView })),
);

const VIEW_LABELS: Record<ViewName, string> = {
  map: "Map",
  dashboard: "Compare",
  listing: "Records",
  about: "About",
};

const THEME_ICON: Record<ThemePreference, React.ReactNode> = {
  light: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6 7 7M17 17l1.4 1.4M18.4 5.6 17 7M7 17l-1.4 1.4" />
    </>
  ),
  dark: <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z" />,
  system: (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 4a8 8 0 0 1 0 16Z" fill="currentColor" />
    </>
  ),
};

const THEME_LABEL: Record<ThemePreference, string> = {
  light: "Light",
  dark: "Dark",
  system: "Same as your device",
};

const THEME_NEXT: Record<ThemePreference, ThemePreference> = {
  light: "dark",
  dark: "system",
  system: "light",
};

function IconButton({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button type="button" className="icon-btn" onClick={onClick} disabled={disabled} aria-label={label} title={label}>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        {children}
      </svg>
    </button>
  );
}

/** Cycles light, dark, same as the device. The label says what is on now and what a click does. */
function ThemeToggle() {
  const { preference, cycle } = useTheme();
  return (
    <IconButton
      label={`Colours: ${THEME_LABEL[preference]}. Switch to ${THEME_LABEL[THEME_NEXT[preference]]}`}
      onClick={cycle}
    >
      {THEME_ICON[preference]}
    </IconButton>
  );
}

export default function App() {
  const view = useStore((s) => s.state.view);
  const dispatch = useStore((s) => s.dispatch);
  const undo = useStore((s) => s.undo);
  const redo = useStore((s) => s.redo);
  const past = useStore((s) => s.past.length);
  const future = useStore((s) => s.future.length);

  useEffect(() => attachHistoryListener(), []);

  return (
    <div className="app">
      <header className="topbar">
        <span className="brand">
          <svg className="brand-logo" viewBox="0 0 200 132" aria-hidden="true">
            <g fill="none" strokeWidth="4" strokeLinejoin="round" strokeLinecap="round">
              {/* The same skyline as public/favicon.svg. */}
              <path
                d="M5,126 L9,68 L16,50 C21,62 28,80 29,102 C28,116 26,122 23,126
                   L46,126 L46,90 L49,90 L49,80 L55,80 L61,68 L61,80 L64,80 L64,126
                   L84,126 L84,99 L87,99 L87,81 L90,81 L90,65 L93,65 L93,51 L96,51 L96,25
                   L98,25 L98,3 L100,2 L102,8 L102,30 L104,30 L104,56 L107,56 L107,70
                   L110,70 L110,86 L113,86 L113,104 L116,104 L116,126
                   L134,126 L134,62 L144,48 L156,62 L156,126
                   L168,126 L168,78 L172,78 L178,60 L184,78 L190,78 L190,126"
              />
              <path d="M17,52 L20,54 L24,32 Z" />
            </g>
          </svg>
          Dubai Estate
        </span>
        <nav className="tabs" aria-label="Main">
          {VIEWS.map((v) => (
            <button
              key={v}
              type="button"
              className="tab"
              aria-current={v === view ? "page" : undefined}
              onClick={() => dispatch({ type: "setView", view: v })}
            >
              {VIEW_LABELS[v]}
            </button>
          ))}
        </nav>
        <div className="topbar-actions">
          <IconButton label="Undo the last change" onClick={undo} disabled={!past}>
            <path d="M8 5 4 9l4 4M4 9h10a5 5 0 0 1 0 10h-3" />
          </IconButton>
          <IconButton label="Redo" onClick={redo} disabled={!future}>
            <path d="m16 5 4 4-4 4M20 9H10a5 5 0 0 0 0 10h3" />
          </IconButton>
          <ThemeToggle />
        </div>
      </header>

      <main className={`viewport${view === "map" ? " flush" : ""}`}>
        <Suspense
          fallback={
            <div className="center-box">
              <Spinner label="Loading…" />
            </div>
          }
        >
          {view === "listing" ? <ListingView /> : null}
          {view === "dashboard" ? <DashboardView /> : null}
          {view === "map" ? <MapView /> : null}
          {view === "about" ? <AboutView /> : null}
        </Suspense>
      </main>

      <AiAssistant />
    </div>
  );
}
