import { useState, type KeyboardEvent, type RefObject } from "react";
import { Plus, Search, X } from "@/components/icons";
import { AnchoredPopover } from "@/components/ui/AnchoredPopover";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { quickReactionChoices, searchEmoji } from "@/components/ui/emojiCatalog";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Tooltip } from "@/components/ui/Tooltip";
import { ICON } from "@/lib/theme/icons";
import "@/components/layout/reaction.css";

const GRID_COLUMNS = 8;

function reactionChoiceLabel(emoji: string, selected: string | undefined): string {
  return emoji === selected ? `Remove ${emoji} reaction` : `React with ${emoji}`;
}

export function ReactionPicker({
  open,
  anchor,
  align = "start",
  selected,
  onPick,
  onClose
}: {
  readonly open: boolean;
  readonly anchor: RefObject<HTMLElement | null>;
  readonly align?: "start" | "end";
  readonly selected: string | undefined;
  readonly onPick: (emoji: string) => void;
  readonly onClose: () => void;
}): React.JSX.Element {
  const [expanded, setExpanded] = useState(false);
  const close = () => {
    setExpanded(false);
    onClose();
  };
  const pick = (emoji: string) => {
    onPick(emoji);
    close();
  };
  return (
    <AnchoredPopover
      open={open}
      onClose={close}
      anchor={anchor}
      align={align}
      gap={4}
      size="content"
      padding="tight"
      dialog
      ariaLabel="React"
      {...(expanded ? {} : { className: "reaction-bar" })}
    >
      {expanded ? (
        <EmojiGrid selected={selected} onPick={pick} onClose={close} />
      ) : (
        <div className="reaction-bar__row">
          {quickReactionChoices(selected).map((emoji) => (
            <EmojiChoice key={emoji} emoji={emoji} selected={selected} onPick={pick} />
          ))}
          <span className="reaction-bar__divider" aria-hidden />
          <Tooltip label="More emoji" side="top">
            <button
              type="button"
              className="reaction-choice"
              data-more
              aria-label="More emoji"
              onClick={() => setExpanded(true)}
            >
              <Plus size={ICON.MD} />
            </button>
          </Tooltip>
        </div>
      )}
    </AnchoredPopover>
  );
}

function EmojiChoice({
  emoji,
  selected,
  onPick
}: {
  readonly emoji: string;
  readonly selected: string | undefined;
  readonly onPick: (emoji: string) => void;
}): React.JSX.Element {
  return (
    <button
      type="button"
      className="reaction-choice"
      aria-pressed={emoji === selected}
      aria-label={reactionChoiceLabel(emoji, selected)}
      onClick={() => onPick(emoji)}
    >
      {emoji}
    </button>
  );
}

function moveGridFocus(event: KeyboardEvent<HTMLElement>): void {
  const step = {
    ArrowLeft: -1,
    ArrowRight: 1,
    ArrowUp: -GRID_COLUMNS,
    ArrowDown: GRID_COLUMNS
  }[event.key];
  if (step === undefined) return;
  const cells = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>(".reaction-grid__cells > button")
  );
  const at = cells.indexOf(document.activeElement as HTMLButtonElement);
  if (at === -1) {
    if (event.key !== "ArrowDown") return;
    event.preventDefault();
    cells[0]?.focus();
    return;
  }
  const next = cells[at + step];
  if (next === undefined) return;
  event.preventDefault();
  next.focus();
}

function EmojiGrid({
  selected,
  onPick,
  onClose
}: {
  readonly selected: string | undefined;
  readonly onPick: (emoji: string) => void;
  readonly onClose: () => void;
}): React.JSX.Element {
  const [query, setQuery] = useState("");
  const { typed, sections } = searchEmoji(query);
  const first = typed ?? sections[0]?.entries[0]?.emoji;
  return (
    <div className="reaction-grid" onKeyDown={moveGridFocus}>
      <div className="reaction-grid__search">
        <Search size={ICON.SM} aria-hidden />
        <Input
          appearance="contained"
          type="text"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search emoji"
          aria-label="Search emoji"
          autoComplete="off"
          spellCheck={false}
          autoFocus
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              if (query === "") onClose();
              else setQuery("");
              return;
            }
            if (event.key !== "Enter" || event.nativeEvent.isComposing || first === undefined)
              return;
            event.preventDefault();
            onPick(first);
          }}
        />
        {query !== "" && (
          <Button
            iconOnly
            size="sm"
            iconTone="faint"
            title="Clear search"
            onClick={() => setQuery("")}
          >
            <X size={ICON.SM} />
          </Button>
        )}
      </div>
      <EdgeScroll className="reaction-grid__scroll">
        {typed !== undefined && (
          <section aria-label="Your emoji">
            <div className="reaction-grid__cells">
              <EmojiChoice emoji={typed} selected={selected} onPick={onPick} />
            </div>
          </section>
        )}
        {sections.map((section) => (
          <section key={section.title} aria-label={section.title}>
            <div className="reaction-grid__title" aria-hidden>
              {section.title}
            </div>
            <div className="reaction-grid__cells">
              {section.entries.map((entry) => (
                <EmojiChoice
                  key={entry.emoji}
                  emoji={entry.emoji}
                  selected={selected}
                  onPick={onPick}
                />
              ))}
            </div>
          </section>
        ))}
        {typed === undefined && sections.length === 0 && (
          <div className="reaction-grid__empty">No emoji found. Paste one to use it.</div>
        )}
      </EdgeScroll>
    </div>
  );
}
