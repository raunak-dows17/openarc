import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import type { Tone } from "./text/markdown";

export type ThemeName = "arc" | "contrast" | "mono";

export interface Theme {
  name: ThemeName;
  accent: string;
  accentSoft: string;
  muted: string;
  text: string;
  success: string;
  warning: string;
  danger: string;
  border: string;
  selection: string;
  code: string;
  dim: string;
}

export const THEMES: Record<ThemeName, Theme> = {
  arc: {
    name: "arc",
    accent: "cyan",
    accentSoft: "blue",
    muted: "gray",
    text: "white",
    success: "green",
    warning: "yellow",
    danger: "red",
    border: "cyan",
    selection: "cyan",
    code: "magenta",
    dim: "gray",
  },
  contrast: {
    name: "contrast",
    accent: "yellow",
    accentSoft: "blue",
    muted: "white",
    text: "white",
    success: "green",
    warning: "yellow",
    danger: "red",
    border: "white",
    selection: "yellow",
    code: "cyan",
    dim: "white",
  },
  mono: {
    name: "mono",
    accent: "white",
    accentSoft: "white",
    muted: "gray",
    text: "white",
    success: "white",
    warning: "white",
    danger: "white",
    border: "gray",
    selection: "white",
    code: "gray",
    dim: "gray",
  },
};

export const THEME_ORDER: ThemeName[] = ["arc", "contrast", "mono"];

export function toneColor(theme: Theme, tone: Tone | undefined): string | undefined {
  switch (tone) {
    case "accent":
      return theme.accent;
    case "muted":
      return theme.muted;
    case "success":
      return theme.success;
    case "warning":
      return theme.warning;
    case "danger":
      return theme.danger;
    case "code":
      return theme.code;
    default:
      return undefined;
  }
}

interface ThemeContextValue {
  theme: Theme;
  name: ThemeName;
  setTheme(name: ThemeName): void;
  cycle(): void;
}

const ThemeContext = createContext<ThemeContextValue>({
  theme: THEMES.arc,
  name: "arc",
  setTheme: () => undefined,
  cycle: () => undefined,
});

export function ThemeProvider({
  children,
  initial = "arc",
}: {
  children: ReactNode;
  initial?: ThemeName;
}) {
  const [name, setName] = useState<ThemeName>(initial);
  const value = useMemo<ThemeContextValue>(
    () => ({
      theme: THEMES[name],
      name,
      setTheme: setName,
      cycle: () =>
        setName((current) => {
          const index = THEME_ORDER.indexOf(current);
          return THEME_ORDER[(index + 1) % THEME_ORDER.length] ?? "arc";
        }),
    }),
    [name],
  );
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  return useContext(ThemeContext);
}
