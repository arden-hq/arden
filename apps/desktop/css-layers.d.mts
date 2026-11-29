export const LAYER_ORDER: readonly string[];
export const DESIGN_HOME: ReadonlyMap<string, string>;
export const NO_LAYER: ReadonlySet<string>;
export function layerOf(path: string): string | null;
export function isFeatureCssInDesign(path: string): boolean;
export function isEntrySheet(path: string, code?: string): boolean;
