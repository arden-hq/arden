import type { ReactNode } from "react";
import { ComposerControls } from "@/components/layout/ComposerControls";
import { shortcutCaps } from "@/lib/shell/shortcuts";
import { Tooltip } from "@/components/ui/Tooltip";
import { ArrowUp, ArrowUpDouble, Paperclip, Stop } from "@/components/icons";
import { Button } from "@/components/ui/Button";
import { DynamicIconSwap, IconSwap } from "@/components/ui/IconSwap";
import { COMPOSER_HOLD, useCommandHold } from "@/hooks/useCommandHold";
import { ICON } from "@/lib/theme/icons";

const COMPOSER_ACTION = { send: "send", queue: "queue", steer: "steer", stop: "stop" } as const;
export type ComposerAction = (typeof COMPOSER_ACTION)[keyof typeof COMPOSER_ACTION];

const ACTION_LABEL: Record<ComposerAction, string> = {
  send: "Send",
  queue: "Queue message",
  steer: "Steer",
  stop: "Stop response"
};

const ACTION_TITLE: Record<ComposerAction, string> = {
  send: "Send",
  queue: "Queue this message. Steer the current run with",
  steer: "Steer the current run with this reply.",
  stop: "Stop response"
};

const HELD_STEER_TITLE = "Steer the current run with this message.";

const QUEUE_FULL_TITLE = "The queue is full. Steer the current run with";

function sendTitle(action: ComposerAction, heldSteer: boolean, queueFull: boolean): string {
  if (heldSteer) return HELD_STEER_TITLE;
  if (action === COMPOSER_ACTION.queue && queueFull) return QUEUE_FULL_TITLE;
  return ACTION_TITLE[action];
}

export function ComposerToolbar({
  onAttach,
  action,
  sendDisabled,
  queueFull = false,
  working,
  onStop,
  onSteer,
  dictation
}: {
  onAttach: () => void;
  action: ComposerAction;
  sendDisabled: boolean;
  queueFull?: boolean;
  working: boolean;
  onStop: () => void;
  onSteer: () => void;
  dictation?: ReactNode;
}): React.JSX.Element {
  const commandHeld = useCommandHold(COMPOSER_HOLD);
  const heldSteer = action === COMPOSER_ACTION.queue && commandHeld;
  const shown: ComposerAction = heldSteer ? "steer" : action;
  const stopping = action === COMPOSER_ACTION.stop;
  const actionLabel = ACTION_LABEL[shown];
  const actionTitle = sendTitle(action, heldSteer, queueFull);
  const steerKeys =
    action === COMPOSER_ACTION.queue && !heldSteer ? shortcutCaps("steerRun") : undefined;
  return (
    <ComposerControls
      start={
        <Button
          iconOnly
          shape="circle"
          className="composer-tool-button composer-toolbar-control board-composer__attach"
          onClick={onAttach}
          aria-label="Attach files"
          title="Attach files"
        >
          <Paperclip size={ICON.LG} />
        </Button>
      }
    >
      {dictation}
      <Tooltip label={actionTitle} shortcut={steerKeys}>
        <Button
          variant="bare"
          type={stopping ? "button" : "submit"}
          onClick={(event) => {
            if (stopping) onStop();
            else if (action === COMPOSER_ACTION.queue && event.metaKey) {
              event.preventDefault();
              onSteer();
            }
          }}
          disabled={!stopping && (sendDisabled || (shown === COMPOSER_ACTION.queue && queueFull))}
          aria-label={actionLabel}
          data-mode={shown}
          data-working={working ? "true" : "false"}
          className="board-composer__send hover:opacity-90 active:scale-[0.97]"
        >
          <IconSwap
            state={stopping ? "b" : "a"}
            iconA={
              <DynamicIconSwap swapKey={shown === COMPOSER_ACTION.steer ? "steer" : "send"}>
                {shown === COMPOSER_ACTION.steer ? (
                  <ArrowUpDouble size={ICON.LG} />
                ) : (
                  <ArrowUp size={ICON.LG} />
                )}
              </DynamicIconSwap>
            }
            iconB={<Stop size={ICON.SM} />}
          />
        </Button>
      </Tooltip>
    </ComposerControls>
  );
}
