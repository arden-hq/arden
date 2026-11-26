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
    <div className="palette-breadcrumbs">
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
            className="palette-breadcrumbs__item"
          >
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onJump(i)}
              {...CORNER.row}
              className="palette-breadcrumbs__control"
            >
              {crumb.label}
            </button>
            <ChevronRight size={ICON.XS} className="palette-breadcrumbs__separator" aria-hidden />
          </motion.div>
        ))}
      </PopPresence>
    </div>
  );
}
