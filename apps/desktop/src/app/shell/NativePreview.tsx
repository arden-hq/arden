import { ComputerControl } from "@/features/computer";
import { useStore } from "@/stores";
import type { useNativePreview } from "@/app/shell/useNativePreview";

export function NativePreview({
  native
}: {
  readonly native: ReturnType<typeof useNativePreview>;
}): React.JSX.Element {
  const position = useStore((s) => s.prefs.browserPreviewPosition);
  const setPref = useStore((s) => s.setPref);
  return (
    <ComputerControl
      key={native.sessionId}
      control={native.control}
      visible={native.active}
      position={position}
      onPositionChange={(next) => setPref("browserPreviewPosition", next)}
    />
  );
}
