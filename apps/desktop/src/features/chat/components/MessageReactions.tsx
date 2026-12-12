import { useRef, useState } from "react";
import { AnimatePresence } from "motion/react";
import { REACTION_ACTOR, type MessageReaction } from "@arden-hq/protocol/chat";
import { SmilePlus } from "@/components/icons";
import { Button } from "@/components/ui/Button";
import { ReactionPill } from "@/components/ui/ReactionPill";
import { ReactionPicker } from "@/components/ui/ReactionPicker";
import {
  canReactTo,
  reactToMessage,
  reactionPillLabel,
  useOwnReaction
} from "@/features/chat/lib/messageReactions";
import { ICON } from "@/lib/theme/icons";
import { useStore } from "@/stores";
import { reactionsOf } from "@/stores/reaction-holder";

export function MessageReactions({ id }: { readonly id: string }): React.JSX.Element {
  const reactions = useStore((s) => reactionsOf(s.messages.get(id)));
  const reactable = useStore((s) => canReactTo(s, id));
  return (
    <AnimatePresence initial={false}>
      {reactions.map((reaction) =>
        reaction.actor === REACTION_ACTOR.user && reactable ? (
          <OwnReaction key={reaction.actor} id={id} reaction={reaction} />
        ) : (
          <ReactionPill
            key={reaction.actor}
            emoji={reaction.emoji}
            mine={reaction.actor === REACTION_ACTOR.user}
            label={reactionPillLabel(reaction)}
          />
        )
      )}
    </AnimatePresence>
  );
}

function OwnReaction({
  id,
  reaction
}: {
  readonly id: string;
  readonly reaction: MessageReaction;
}): React.JSX.Element {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <ReactionPill
        ref={anchor}
        emoji={reaction.emoji}
        mine
        label={reactionPillLabel(reaction)}
        expanded={open}
        onPress={() => setOpen((shown) => !shown)}
      />
      <ReactionPicker
        open={open}
        anchor={anchor}
        selected={reaction.emoji}
        onPick={(emoji) => void reactToMessage(id, emoji)}
        onClose={() => setOpen(false)}
      />
    </>
  );
}

export function MessageReactButton({ id }: { readonly id: string }): React.JSX.Element | null {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const reactable = useStore((s) => canReactTo(s, id));
  const selected = useOwnReaction(id, open);
  if (!reactable) return null;
  return (
    <>
      <Button
        ref={anchor}
        iconOnly
        size="sm"
        iconTone="faint"
        className="aria-expanded:bg-[var(--state-hover-bg)] aria-expanded:text-ink-soft"
        aria-haspopup="dialog"
        aria-expanded={open}
        title="React"
        onClick={() => setOpen((shown) => !shown)}
      >
        <SmilePlus size={ICON.SM} />
      </Button>
      <ReactionPicker
        open={open}
        anchor={anchor}
        align="end"
        selected={selected}
        onPick={(emoji) => void reactToMessage(id, emoji)}
        onClose={() => setOpen(false)}
      />
    </>
  );
}
