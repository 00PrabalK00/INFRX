export interface Theme {
  name: string;
  accent: string;
  user: string;
  agent: string;
  tool: string;
  info: string;
  error: string;
  border: string;
  dim: string;
}

export const THEMES: Record<string, Theme> = {
  dark: {
    name: "dark",
    accent: "cyan",
    user: "cyan",
    agent: "white",
    tool: "magenta",
    info: "gray",
    error: "red",
    border: "gray",
    dim: "gray",
  },
  light: {
    name: "light",
    accent: "blue",
    user: "blue",
    agent: "black",
    tool: "magenta",
    info: "gray",
    error: "red",
    border: "gray",
    dim: "gray",
  },
  contrast: {
    name: "contrast",
    accent: "yellow",
    user: "yellow",
    agent: "white",
    tool: "magentaBright",
    info: "whiteBright",
    error: "redBright",
    border: "whiteBright",
    dim: "white",
  },
};

let active: Theme = THEMES.dark!;

export function setTheme(name: string): Theme {
  const next = THEMES[name];
  if (!next) throw new Error(`Unknown theme: ${name}. Available: ${Object.keys(THEMES).join(", ")}`);
  active = next;
  return next;
}

export function getTheme(): Theme {
  return active;
}
