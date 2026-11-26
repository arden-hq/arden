export const ROOT_THEME = { light: "light", dark: "dark" } as const;
export type RootTheme = (typeof ROOT_THEME)[keyof typeof ROOT_THEME];

export function rootThemeIsDark(): boolean {
  return document.documentElement.dataset.theme === ROOT_THEME.dark;
}
