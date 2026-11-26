import { SpaceName } from "@/components/domain/space-mark/SpaceName";
import { Tooltip } from "@/components/ui/Tooltip";
import { useTruncated } from "@/hooks/useTruncated";
import { useStore } from "@/stores";
import { toggleSpacePanel, useSpacePanelStore } from "@/stores/space-panel";
import { HeadTrigger } from "@/components/ui/HeadTrigger";

export function SpacePill({
  spaceKey,
  name
}: {
  spaceKey: string;
  name: string;
}): React.JSX.Element {
  const shownName = useStore((s) => s.spaces.detailByKey[spaceKey]?.title) ?? name;
  const open = useSpacePanelStore((state) => state.spaceKey === spaceKey);
  const [textRef, truncated] = useTruncated<HTMLSpanElement>(shownName);
  return (
    <Tooltip label={shownName} disabled={!truncated || open}>
      <HeadTrigger
        aria-label={`${shownName} Space`}
        aria-haspopup="dialog"
        aria-expanded={open}
        active={open}
        onClick={() => toggleSpacePanel(spaceKey)}
      >
        <SpaceName spaceKey={spaceKey} textRef={textRef}>
          {shownName}
        </SpaceName>
      </HeadTrigger>
    </Tooltip>
  );
}
