/**
 * Light / dark theme for the public pages (landing and sign-in). Light is the default.
 * The choice is remembered in localStorage. The signed-in app is always dark and never reads it.
 */
import { useLayoutEffect, useSyncExternalStore } from "react";

export type Theme = "light" | "dark";
export const THEME_KEY = "bloom-theme";
export const DEFAULT_THEME: Theme = "light";

/** Anything that is not exactly "dark" (nothing saved, a stale value) means the default. */
export const parseTheme = (v: string | null | undefined): Theme => (v === "dark" ? "dark" : DEFAULT_THEME);

function readSaved(): Theme {
  try { return parseTheme(window.localStorage.getItem(THEME_KEY)); } catch { return DEFAULT_THEME; } // storage can be blocked (private mode, cookies off)
}

let current: Theme = typeof window === "undefined" ? DEFAULT_THEME : readSaved();
const listeners = new Set<() => void>();
function publish(next: Theme) { if (next === current) return; current = next; listeners.forEach((l) => l()); }

export function setTheme(next: Theme) {
  publish(next);
  try { window.localStorage.setItem(THEME_KEY, next); } catch { /* the choice then lasts until the tab closes */ }
}
export const toggleTheme = () => setTheme(current === "light" ? "dark" : "light");
export const getTheme = () => current;

// another tab changed the choice: follow it
if (typeof window !== "undefined") window.addEventListener("storage", (e) => { if (e.key === THEME_KEY) publish(parseTheme(e.newValue)); });

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const useTheme = (): Theme => useSyncExternalStore(subscribe, () => current, () => DEFAULT_THEME);

/* The page background, scrollbars and the browser's own bar follow the theme through one attribute on <html>.
   index.html sets it before first paint (so there is no dark flash) and a public page keeps it up to date. */
const APP_COLOUR = "#0b0c10", LIGHT_COLOUR = "#f7f6fb";
function paint(theme: Theme | null) {
  const root = document.documentElement;
  if (theme) root.dataset.pub = theme; else delete root.dataset.pub;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "light" ? LIGHT_COLOUR : APP_COLOUR);
}
/** Removes the public-page mark again, so the signed-in app is never touched by it. */
export const clearPublicTheme = () => paint(null);

/** For the top of a public page: gives back the theme, and marks <html> for as long as the page is on screen. */
export function usePublicTheme(): Theme {
  const theme = useTheme();
  useLayoutEffect(() => { paint(theme); return clearPublicTheme; }, [theme]);
  return theme;
}

/** A small round sun/moon button. It shows the mode a click switches to. */
export function ThemeToggle({ className }: { className?: string }) {
  const theme = useTheme();
  const label = theme === "light" ? "Switch to dark mode" : "Switch to light mode";
  return (
    <button type="button" className={className ? `m-theme ${className}` : "m-theme"} onClick={toggleTheme} aria-label={label} title={label}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
        {theme === "light"
          ? <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
          : <><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" /></>}
      </svg>
    </button>
  );
}
