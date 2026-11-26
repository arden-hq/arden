import {
  type SelectionGeometry,
  type SelectionKind,
  SELECTION_KIND
} from "@/components/ui/useSelectionIndicator";
import "@/components/layout/selection-track.css";
import { CORNER } from "@/components/layout/corners";

export function TabIndicator({
  variant,
  geometry,
  ready,
  reducedMotion
}: {
  variant: SelectionKind;
  geometry: SelectionGeometry | undefined;
  ready: boolean;
  reducedMotion: boolean;
}): React.JSX.Element {
  return (
    <span
      aria-hidden="true"
      data-tab-indicator={variant}
      {...CORNER.fill}
      data-ready={ready ? "true" : undefined}
      hidden={!geometry}
      className="arden-tab-indicator"
      style={
        geometry
          ? {
              width: `${geometry.width}px`,
              height: `${geometry.height}px`,
              transform: `translate(${geometry.x}px, ${geometry.y}px)`,
              transition:
                variant === SELECTION_KIND.sidebar || !ready || reducedMotion ? "none" : undefined
            }
          : { transition: "none" }
      }
    />
  );
}
