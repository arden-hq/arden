import { navigateToSpace } from "@/actions/navigation";
import { SPACE_ROW_MARK_SIZE, SpaceMark } from "@/components/domain/space-mark/SpaceMark";
import { CORNER } from "@/components/layout/corners";
import { Button, type ButtonProps } from "@/components/ui/Button";
import { StatusMark } from "@/components/ui/StatusMark";
import { SpaceDetail } from "@/features/sessions/components/SpaceDetail";
import type { SpaceItem } from "@/features/sessions/lib/useSpaces";
import { SPACE_MARK_STATE } from "@/components/domain/space-mark/causticRenderer";

export function SpaceTile({
  space: item,
  tipSide,
  markSize = SPACE_ROW_MARK_SIZE,
  dot = false,
  ...rest
}: {
  readonly space: SpaceItem;
  readonly tipSide?: ButtonProps["tooltipSide"];
  readonly markSize?: number;
  readonly dot?: boolean;
} & Omit<ButtonProps, "children" | "size" | "iconOnly" | "onClick">): React.JSX.Element {
  const { space, ask, state, active, unread } = item;
  const blocked = state === SPACE_MARK_STATE.blocked;
  const said = [space.title, ask, dot && unread ? "unread" : undefined].filter(Boolean);
  return (
    <Button
      iconOnly
      size="lg"
      tooltip={
        <span className="flex min-w-0 flex-col">
          <span className="truncate">{space.title}</span>
          <span className="min-w-0 opacity-70">
            <SpaceDetail space={item} />
          </span>
        </span>
      }
      tooltipSide={tipSide}
      className="space-tile"
      {...CORNER.row}
      aria-label={said.join(", ")}
      aria-current={active ? "page" : undefined}
      data-active={active || undefined}
      data-space-key={space.key}
      onClick={() => void navigateToSpace(space.key)}
      {...rest}
    >
      <SpaceMark spaceKey={space.key} state={state} size={markSize} />
      {dot && (blocked || unread) && (
        <StatusMark
          kind="dot"
          tone={blocked ? "warn" : "ink"}
          ringed
          className="absolute top-0.75 right-0.75"
        />
      )}
    </Button>
  );
}
