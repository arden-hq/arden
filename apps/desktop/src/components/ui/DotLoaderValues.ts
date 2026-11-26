export const DOT_LOADER_CHROMA = { none: "none", motion: "motion", radial: "radial" } as const;
export type DotLoaderChroma = (typeof DOT_LOADER_CHROMA)[keyof typeof DOT_LOADER_CHROMA];
