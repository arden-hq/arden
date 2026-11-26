import type { ReactNode } from "react";
import { motion, useReducedMotionConfig } from "motion/react";
import clsx from "clsx";
import { X } from "@/components/icons";
import { Button } from "@/components/ui/Button";
import { composerSectionMotion } from "@/features/chat/lib/composerMotion";
import { ICON } from "@/lib/theme/icons";

const RAIL_TONE = { plain: "plain", accent: "accent" } as const;
type RailTone = (typeof RAIL_TONE)[keyof typeof RAIL_TONE];

export function ComposerRailItem({
  tone = "plain",
  icon,
  leading,
  role,
  onClose,
  closeLabel,
  children
}: {
  tone?: RailTone;
  icon?: ReactNode;
  leading?: ComposerRailItemLeading;
  role?: "status";
  onClose?: () => void;
  closeLabel?: string;
  children: ReactNode;
}): React.JSX.Element {
  const reducedMotion = useReducedMotionConfig();
  return (
    <motion.div
      {...composerSectionMotion(reducedMotion)}
      role={role}
      data-tone={tone}
      data-lead={icon || leading === COMPOSER_RAIL_ITEM_LEADING.glyph ? "glyph" : "text"}
      className={clsx(
        "board-composer__rail flex min-w-0 items-center gap-2 text-xs",
        tone === RAIL_TONE.accent && "text-accent-strong bg-accent-soft/40",
        tone === RAIL_TONE.plain && "text-muted"
      )}
    >
      {icon}
      {children}
      {onClose && (
        <span className="ml-auto flex shrink-0">
          <Button iconOnly size="2xs" iconTone="faint" onClick={onClose} title={closeLabel}>
            <X size={ICON.XS} />
          </Button>
        </span>
      )}
    </motion.div>
  );
}

const COMPOSER_RAIL_ITEM_LEADING = { glyph: "glyph" } as const;
type ComposerRailItemLeading =
  (typeof COMPOSER_RAIL_ITEM_LEADING)[keyof typeof COMPOSER_RAIL_ITEM_LEADING];
