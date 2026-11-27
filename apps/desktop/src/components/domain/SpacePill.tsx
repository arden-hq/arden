import { useState } from "react";
import { ChevronDown } from "@/components/icons";
import { SpaceName } from "@/components/domain/space-mark/SpaceName";
import { spaceChoices } from "@/components/domain/space-mark/spaceChoices";
import { ContextMenu } from "@/components/ui/ContextMenu";
import { menuUnder, type MenuAt } from "@/components/ui/menuAt";
import { ICON } from "@/lib/theme/icons";

const PROPOSAL_SPACE_MENU_GROUP = "proposal-space";

export function SpacePill({
  options,
  value,
  label,
  title,
  disabled,
  onPick
}: {
  options: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  value: string | undefined;
  label: string;
  title: string;
  disabled: boolean;
  onPick: (id: string) => void;
}): React.JSX.Element | null {
  const [menuAt, setMenuAt] = useState<MenuAt | null>(null);
  const current = options.find((option) => option.id === value);
  if (current === undefined) return null;
  return (
    <>
      <button
        type="button"
        className="inline-flex items-center gap-1 max-w-32 min-h-[var(--control-size-sm)] mr-1 px-2 rounded-control bg-[var(--surface-muted)] text-ink [font:var(--type-meta-strong)] whitespace-nowrap hover:not-disabled:bg-[var(--state-selected-bg)] [&_svg]:flex-none [&_svg]:text-whisper focus-visible:outline-none focus-visible:shadow-[var(--focus-ring)]"
        aria-haspopup="menu"
        aria-expanded={menuAt !== null}
        aria-label={`${label}: ${current.name}`}
        title={title}
        disabled={disabled}
        onClick={(event) => setMenuAt(menuAt === null ? menuUnder(event, "start") : null)}
      >
        <SpaceName spaceKey={current.id}>{current.name}</SpaceName>
        <ChevronDown size={ICON.XS} aria-hidden />
      </button>
      <ContextMenu
        state={menuAt}
        onClose={() => setMenuAt(null)}
        ariaLabel={label}
        dismissGroup={PROPOSAL_SPACE_MENU_GROUP}
        entries={spaceChoices(
          options.map((option) => ({ key: option.id, name: option.name })),
          value,
          onPick
        )}
      />
    </>
  );
}
