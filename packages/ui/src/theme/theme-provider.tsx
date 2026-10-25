import * as React from "react";

export const THEME_STORAGE_KEY = "propfirm-theme";

export type Theme = "dark" | "light";

interface ThemeContextValue {
  readonly theme: Theme;
  readonly setTheme: (theme: Theme) => void;
  readonly toggleTheme: () => void;
}

interface ThemeProviderProps {
  readonly children: React.ReactNode;
  readonly storageKey?: string;
  readonly legacyStorageKey?: string;
}

const ThemeContext = React.createContext<ThemeContextValue | undefined>(undefined);

export function isTheme(value: string | null): value is Theme {
  return value === "dark" || value === "light";
}

function readStoredTheme(storageKey: string, legacyStorageKey?: string): Theme {
  try {
    const storedTheme = window.localStorage.getItem(storageKey);
    if (isTheme(storedTheme)) return storedTheme;
    const legacyTheme = legacyStorageKey ? window.localStorage.getItem(legacyStorageKey) : null;
    if (legacyStorageKey && isTheme(legacyTheme)) {
      try {
        window.localStorage.setItem(storageKey, legacyTheme);
        window.localStorage.removeItem(legacyStorageKey);
      } catch {
        // Keep the existing preference even when migration storage is unavailable.
      }
      return legacyTheme;
    }
    return "dark";
  } catch {
    return "dark";
  }
}

function applyTheme(theme: Theme, suppressTransitions: boolean): void {
  const root = document.documentElement;
  let transitionBlocker: HTMLStyleElement | undefined;

  if (suppressTransitions) {
    transitionBlocker = document.createElement("style");
    transitionBlocker.dataset["themeTransitionBlocker"] = "true";
    transitionBlocker.textContent =
      "*,*::before,*::after{transition:none!important;animation-duration:0.01ms!important}";
    document.head.append(transitionBlocker);
  }

  root.dataset["theme"] = theme;
  const themeColor = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  themeColor?.setAttribute("content", theme === "dark" ? "#060708" : "#f5f8f6");

  if (transitionBlocker !== undefined) {
    void root.offsetHeight;
    window.requestAnimationFrame(() => transitionBlocker?.remove());
  }
}

export function ThemeProvider({
  children,
  storageKey = THEME_STORAGE_KEY,
  legacyStorageKey,
}: ThemeProviderProps) {
  const [theme, setThemeState] = React.useState<Theme>(() =>
    readStoredTheme(storageKey, legacyStorageKey),
  );

  React.useLayoutEffect(() => {
    applyTheme(theme, false);
  }, [theme]);

  const setTheme = React.useCallback(
    (nextTheme: Theme) => {
      try {
        window.localStorage.setItem(storageKey, nextTheme);
      } catch {
        // Storage can be unavailable in privacy-restricted contexts; the in-page theme still works.
      }
      applyTheme(nextTheme, true);
      setThemeState(nextTheme);
    },
    [storageKey],
  );

  const toggleTheme = React.useCallback(() => {
    setTheme(theme === "dark" ? "light" : "dark");
  }, [setTheme, theme]);

  const value = React.useMemo(
    () => ({
      theme,
      setTheme,
      toggleTheme,
    }),
    [setTheme, theme, toggleTheme],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const context = React.useContext(ThemeContext);
  if (context === undefined) {
    throw new Error("useTheme must be used within a ThemeProvider");
  }
  return context;
}
