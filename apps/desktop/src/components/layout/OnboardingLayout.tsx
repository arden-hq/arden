import { useRef, type ReactElement, type ReactNode } from "react";
import { useScrollFade } from "@/components/ui/scrollFade";
import { motion } from "motion/react";
import { DISTANCE, EASE_OUT, MOTION } from "@/lib/motion/tokens";

export function FirstRunColumn({ children }: { children: ReactNode }): ReactElement {
  return (
    <motion.div
      className="flex flex-col w-[min(calc(100%-48px),28rem)] text-left [&>:is(.first-run\_\_status,.first-run\_\_models,.first-run\_\_foot,.inline-error)]:mt-6 [&>:is(.first-run\_\_status,.first-run\_\_models,.first-run\_\_foot,.inline-error)]:mb-0 [&>[data-text=body]]:pt-2 [&_.first-run\_\_model_.settings-setting-detail]:text-pretty [&>.first-run\_\_status_.settings-setting-detail]:my-0 [&>.first-run\_\_status_.settings-setting-detail]:pt-1 [&>.first-run\_\_foot]:flex [&>.first-run\_\_foot]:flex-col [&>.first-run\_\_foot]:items-start [&>.first-run\_\_foot]:gap-3 [&_.first-run\_\_slot]:flex [&_.first-run\_\_slot]:items-center [&_.first-run\_\_slot]:gap-2 [&_.first-run\_\_slot]:min-h-[var(--control-size-md)] [&>.first-run\_\_models]:flex [&>.first-run\_\_models]:flex-col [&>.first-run\_\_models]:gap-4 [&_.first-run\_\_model]:grid [&_.first-run\_\_model]:grid-cols-[minmax(0,1fr)_auto] [&_.first-run\_\_model]:gap-x-6 [&_.first-run\_\_model]:items-start [&_.first-run\_\_model-title]:flex [&_.first-run\_\_model-title]:items-baseline [&_.first-run\_\_model-title]:flex-wrap [&_.first-run\_\_model-title]:gap-1.5"
      initial={{ opacity: 0, y: DISTANCE.subtle }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: MOTION.sheet, ease: EASE_OUT }}
    >
      {children}
    </motion.div>
  );
}

export function FirstRunPage({
  known,
  children
}: {
  known: boolean;
  children: ReactNode;
}): ReactElement {
  const page = useRef<HTMLElement>(null);
  useScrollFade(page, true);
  return (
    <main
      ref={page}
      className="scroll-frame__body"
      aria-busy={known ? undefined : true}
      aria-label={known ? "Welcome to Arden" : undefined}
    >
      <div className="flex items-center justify-center py-10 min-h-full">{children}</div>
    </main>
  );
}
