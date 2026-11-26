import clsx from "clsx";
import { Hourglass } from "@/components/icons";
import { Button } from "@/components/ui/Button";
import { ICON } from "@/lib/theme/icons";
import { ComposerRailItem } from "@/features/chat/components/ComposerRailItem";
import {
  resetPhrase,
  windowName,
  type ChatLimitState,
  CHAT_LIMIT_STATE_KIND
} from "@/lib/planLimits";
import { KEEP_GOING, LIMIT_SETTINGS_CHANGE } from "@arden-hq/protocol/settings";
import { closeLowLimitNote, updatePlanLimits } from "@/stores/plan-limits";

function sentence(
  state: Exclude<ChatLimitState, { kind: "clear" | "using_credits" }>,
  now: number
): string {
  const name = windowName(state.window);
  const resets = `resets ${resetPhrase(state.window.resets_at, now)}`;
  switch (state.kind) {
    case CHAT_LIMIT_STATE_KIND.low:
      return `${Math.round(state.window.used_percent)}% of the ${name} limit used, ${resets}`;
    case CHAT_LIMIT_STATE_KIND.stopped:
      return `Paused at ${state.limit}% of the ${name} limit, ${resets}`;
    case CHAT_LIMIT_STATE_KIND.goingPast:
      return `Going past ${state.limit}% until ${resetPhrase(state.until, now)}. Available credits can be used after the plan limit.`;
    case CHAT_LIMIT_STATE_KIND.usedUp:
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
  if (state.kind === CHAT_LIMIT_STATE_KIND.usingCredits) return null;
  return (
    <ComposerRailItem
      leading="glyph"
      role="status"
      {...(state.kind === CHAT_LIMIT_STATE_KIND.low && {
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
              state.kind === CHAT_LIMIT_STATE_KIND.stopped ||
                state.kind === CHAT_LIMIT_STATE_KIND.usedUp
                ? "text-warn"
                : "text-muted"
            )}
          />
          <span className="min-w-0 text-pretty">{sentence(state, now)}</span>
        </span>
        {state.kind === CHAT_LIMIT_STATE_KIND.stopped && (
          <Button
            size="sm"
            onClick={() =>
              void updatePlanLimits([
                {
                  kind: LIMIT_SETTINGS_CHANGE.keepGoing,
                  value: { kind: KEEP_GOING.until, until: state.window.resets_at }
                }
              ])
            }
          >
            {state.window.used_percent >= 100 ? "Use credits" : "Keep going"}
          </Button>
        )}
        {state.kind === CHAT_LIMIT_STATE_KIND.goingPast && (
          <Button
            size="sm"
            variant="quiet"
            onClick={() =>
              void updatePlanLimits([
                { kind: LIMIT_SETTINGS_CHANGE.keepGoing, value: { kind: KEEP_GOING.off } }
              ])
            }
          >
            Stop at {state.limit}%
          </Button>
        )}
      </div>
    </ComposerRailItem>
  );
}
