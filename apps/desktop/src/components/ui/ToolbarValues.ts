export const TOOLBAR_CHROME = { browser: "browser", terminal: "terminal" } as const;

export type ToolbarChrome = (typeof TOOLBAR_CHROME)[keyof typeof TOOLBAR_CHROME];
