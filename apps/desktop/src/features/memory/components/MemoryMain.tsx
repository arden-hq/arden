import { AnimatePresence, motion, useReducedMotionConfig } from "motion/react";
import { EmptyMessage } from "@/components/layout/EmptyMessage";
import { MemoryEditor, MemoryNote } from "@/features/memory/components/MemoryNote";
import { MOTION, ROUTE_FADE_TRANSITION } from "@/lib/motion/tokens";

const SWAP = {
  enter: { opacity: 0 },
  center: { opacity: 1, transition: ROUTE_FADE_TRANSITION },
  exit: { opacity: 0, pointerEvents: "none" as const, transition: ROUTE_FADE_TRANSITION }
} as const;

export function MemoryMain({
  labelledBy,
  editor,
  pageKey,
  workspaceEmpty,
  note
}: {
  labelledBy: string | undefined;
  editor: React.ComponentProps<typeof MemoryEditor> | null;
  pageKey: string;
  workspaceEmpty: boolean;
  note: React.ComponentProps<typeof MemoryNote>;
}): React.JSX.Element {
  const reduce = useReducedMotionConfig();
  return (
    <main
      id="memory-note-panel"
      aria-label={editor ? "Memory editor" : "Memory note"}
      aria-labelledby={labelledBy}
      className="mw-main relative flex-1 overflow-hidden"
    >
      {editor ? (
        <div className="absolute inset-0 min-h-0">
          <MemoryEditor {...editor} />
        </div>
      ) : (
        <AnimatePresence initial={false} mode="sync">
          <motion.div
            key={pageKey}
            variants={SWAP}
            className="absolute inset-0 min-h-0"
            initial={reduce ? false : "enter"}
            animate="center"
            exit={reduce ? { opacity: 0, transition: { duration: MOTION.reduced } } : "exit"}
          >
            {workspaceEmpty ? (
              <EmptyMessage kind="memory" title="No page open" detail="Choose a page from Files." />
            ) : (
              <MemoryNote {...note} />
            )}
          </motion.div>
        </AnimatePresence>
      )}
    </main>
  );
}
