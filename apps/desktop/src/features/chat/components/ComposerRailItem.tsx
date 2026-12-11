import type { ReactNode, Ref } from "react";
import { motion, useReducedMotionConfig } from "motion/react";
import clsx from "clsx";
import { Stack } from "@/components/layout/Layout";
import { CloseButton } from "@/components/ui/CloseButton";
import { composerSectionMotion } from "@/features/chat/lib/composerMotion";

type RailTone = "plain" | "accent";

export function ComposerRailItem({
  ref,
  tone = "plain",
  icon,
  leading,
  role,
  onClose,
  closeLabel,
  children
}: {
  ref?: Ref<HTMLDivElement> | undefined;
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
      ref={ref}
      {...composerSectionMotion(reducedMotion)}
      role={role}
      data-tone={tone}
      data-lead={icon || leading === "glyph" ? "glyph" : "text"}
      className={clsx(
        "board-composer__rail flex min-w-0 items-center gap-2 text-fixed-metadata leading-[calc(1/0.75)]",
        tone === "accent" && "text-accent-strong bg-accent-soft/40",
        tone === "plain" && "text-muted"
      )}
    >
      {icon}
      {children}
      {onClose && (
        <Stack row nowrap push>
          <CloseButton iconOnly size="2xs" iconTone="faint" onClick={onClose} title={closeLabel} />
        </Stack>
      )}
    </motion.div>
  );
}

type ComposerRailItemLeading = "glyph";
