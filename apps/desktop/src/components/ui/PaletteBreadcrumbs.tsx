import { motion } from "motion/react";
import { PopPresence } from "@/components/ui/PopPresence";
import { ChevronRight } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";
import { EASE_SNAP, MOTION, STAGGER } from "@/lib/motion/tokens";
import { CORNER } from "@/components/layout/corners";

export function PaletteBreadcrumbs({
  crumbs,
  onJump
}: {
  crumbs: readonly { id: string; label: string }[];
  onJump: (depth: number) => void;
}): React.JSX.Element | null {
  if (crumbs.length === 0) return null;
  return (
    <div className="flex items-center gap-1 shrink-0">
      <PopPresence>
        {crumbs.map((crumb, i) => (
          <motion.div
            key={`${i}:${crumb.id}`}
            layout
            initial={{ opacity: 0, x: -4 }}
            animate={{
              opacity: 1,
              x: 0,
              transition: { duration: MOTION.snap, ease: EASE_SNAP, delay: i * STAGGER.row }
            }}
            exit={{ opacity: 0, x: -4 }}
            transition={{ duration: MOTION.snap, ease: EASE_SNAP }}
            className="flex items-center gap-1 shrink-0"
          >
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onJump(i)}
              {...CORNER.row}
              className="h-[var(--picker-row-size)] px-[var(--picker-row-inset)] whitespace-nowrap [font:var(--type-meta)] text-ink-soft bg-panel-soft transition-colors duration-[var(--motion-snap)] hover:text-ink hover:bg-sunken"
            >
              {crumb.label}
            </button>
            <ChevronRight size={ICON.XS} className="shrink-0 text-muted" aria-hidden />
          </motion.div>
        ))}
      </PopPresence>
    </div>
  );
}
