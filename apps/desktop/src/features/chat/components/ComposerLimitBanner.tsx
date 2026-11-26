import clsx from "clsx";
import { Hourglass } from "@/components/icons";
import { Button } from "@/components/ui/Button";
import { ICON } from "@/lib/theme/icons";
import { ComposerRailItem } from "@/features/chat/components/ComposerRailItem";
import { resetPhrase, windowName, type ChatLimitState } from "@/lib/planLimits";
import { closeLowLimitNote, updatePlanLimits } from "@/stores/plan-limits";

function sentence(
  state: Exclude<ChatLimitState, { kind: "clear" | "using_credits" }>,
  now: number
): string {
  const name = windowName(state.window);
  const resets = `resets ${resetPhrase(state.window.resets_at, now)}`;
  switch (state.kind) {
    case "low":
      return `${Math.round(state.window.used_percent)}% of the ${name} limit used, ${resets}`;
    case "stopped":
      return `Paused at ${state.limit}% of the ${name} limit, ${resets}`;
    case "going_past":
      return `Going past ${state.limit}% until ${resetPhrase(state.until, now)}. Available credits can be used after the plan limit.`;
    case "used_up":
      return `${name.charAt(0).toUpperCase()}${name.slice(1)} limit used up, ${resets}`;
  }
}

export function ComposerLimitBanner({
  state,
  now
}: {
  state: Exclude<ChatLimitState, { kind: "clear" }>;
  now: number;
}): React.JSX.Element | null {
  if (state.kind === "using_credits") return null;
  return (
    <ComposerRailItem
      leading="glyph"
      role="status"
      {...(state.kind === "low" && {
        onClose: () => closeLowLimitNote(state.window.resets_at),
        closeLabel: "Hide until the limit resets"
      })}
    >
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className="flex min-w-0 flex-[1_1_16rem] items-start gap-1.5">
          <Hourglass
            aria-hidden
            size={ICON.SM}
            className={clsx(
              "shrink-0",
              state.kind === "stopped" || state.kind === "used_up" ? "text-warn" : "text-muted"
            )}
          />
          <span className="min-w-0 text-pretty">{sentence(state, now)}</span>
        </span>
        {state.kind === "stopped" && (
          <Button
            size="sm"
            onClick={() => void updatePlanLimits({ keepGoingUntil: state.window.resets_at })}
          >
            {state.window.used_percent >= 100 ? "Use credits" : "Keep going"}
          </Button>
        )}
        {state.kind === "going_past" && (
          <Button
            size="sm"
            variant="quiet"
            onClick={() => void updatePlanLimits({ keepGoingUntil: null })}
          >
            Stop at {state.limit}%
          </Button>
        )}
      </div>
    </ComposerRailItem>
  );
}
