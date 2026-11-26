import type { PreviewData } from "./previewSources";

export const PREVIEW_PHASE_KIND = {
  ready: "ready",
  error: "error",
  none: "none",
  loading: "loading",
  missing: "missing"
} as const;

export type PreviewPhase =
  | { readonly kind: typeof PREVIEW_PHASE_KIND.loading }
  | { readonly kind: typeof PREVIEW_PHASE_KIND.ready; readonly data: PreviewData }
  | { readonly kind: typeof PREVIEW_PHASE_KIND.none }
  | { readonly kind: typeof PREVIEW_PHASE_KIND.missing }
  | { readonly kind: typeof PREVIEW_PHASE_KIND.error };
