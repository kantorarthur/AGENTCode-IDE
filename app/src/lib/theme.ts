// Light ("paper") and dark ("graphite") themes. The choice is stored with the settings;
// "system" follows the operating system and updates live when it changes.

export type ThemePreference = "system" | "light" | "dark";
export type Theme = "light" | "dark";

const darkQuery = () => window.matchMedia("(prefers-color-scheme: dark)");

export function resolveTheme(preference: ThemePreference): Theme {
  if (preference !== "system") {
    return preference;
  }
  return darkQuery().matches ? "dark" : "light";
}

export function applyTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
}

export function watchSystemTheme(onChange: (theme: Theme) => void): () => void {
  const query = darkQuery();
  const handler = () => onChange(query.matches ? "dark" : "light");
  query.addEventListener("change", handler);
  return () => query.removeEventListener("change", handler);
}

export function editorTheme(theme: Theme): string {
  return theme === "dark" ? "agentic-graphite" : "agentic-paper";
}
