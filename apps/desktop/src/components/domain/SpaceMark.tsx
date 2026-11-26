import CircleIcon from "@hugeicons/core-free-icons/CircleIcon";
import { Icon } from "@/components/icons";
import type { DotLoaderVariant } from "@/components/ui/DotLoader";
import { MotionMark } from "@/components/ui/MotionMark";
import type { SpaceMarkState } from "@/domain/space/spaceIcons";

export function SpaceMark({
  state,
  size,
  className
}: {
  readonly state: SpaceMarkState;
  readonly size: number;
  readonly className?: string | undefined;
}): React.JSX.Element {
  const motion = MOTION[state];
  if (motion === undefined) {
    return <Icon icon={CircleIcon} size={size} className={className} aria-hidden />;
  }
  return <MotionMark motion={motion} size={size} className={className} />;
}

const MOTION: Record<SpaceMarkState, DotLoaderVariant | undefined> = {
  idle: undefined,
  working: "wave",
  both: "wave",
  unread: "unread",
  waiting: "breathe"
};
