export type RootTheme = "light" | "dark";

export function rootThemeIsDark(): boolean {
  return document.documentElement.dataset.theme === "dark";
}
