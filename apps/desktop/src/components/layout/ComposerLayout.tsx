import type { JSX, ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotionConfig } from "motion/react";
import { Check, X } from "@/components/icons";
import { Button } from "@/components/ui/Button";
import { Tooltip } from "@/components/ui/Tooltip";
import { shortcutCaps } from "@/lib/shell/shortcuts";
import { ICON } from "@/lib/theme/icons";
import { BLUR, EASE_OUT, MOTION } from "@/lib/motion/tokens";
import { withCssVars } from "@/lib/dom/cssVars";
import "./composer-layout.css";

const composerMetrics = withCssVars({
  "--composer-control-glyph": `${ICON.LG}px`,
  "--composer-stop-glyph": `${ICON.SM}px`
});

type ComposerLayoutRole = "full" | "compact" | "compact-inline" | "capture";

export function ComposerLayout({
  role,
  children
}: {
  role: ComposerLayoutRole;
  children: ReactNode;
}): JSX.Element {
  return (
    <div className="composer-layout" data-composer-layout={role} style={composerMetrics}>
      {children}
    </div>
  );
}

export function ComposerInputRow({ children }: { children: ReactNode }): JSX.Element {
  return <div className="board-composer__input-row">{children}</div>;
}

export function ComposerPrelude({ children }: { children: ReactNode }): JSX.Element {
  return <div className="composer-prelude">{children}</div>;
}

export function ComposerFoot({ children }: { children: ReactNode }): JSX.Element {
  return (
    <div className="composer-foot" style={composerMetrics}>
      {children}
    </div>
  );
}

export function ComposerAttachments({ children }: { children: ReactNode }): JSX.Element {
  return <div className="composer-attachments">{children}</div>;
}

export function ComposerStack({ children }: { children: ReactNode }): JSX.Element {
  return <div className="board-composer-stack">{children}</div>;
}

export function ComposerWrap({ children }: { children: ReactNode }): JSX.Element {
  return <div className="board-composer-wrap reading-column">{children}</div>;
}

export function ComposerDictationBar({
  shown,
  busy,
  label,
  stamp,
  onCancel,
  onStop,
  children
}: {
  shown: boolean;
  busy: boolean;
  label: string;
  stamp: ReactNode;
  onCancel: () => void;
  onStop: () => void;
  children: ReactNode;
}): JSX.Element {
  const reduced = useReducedMotionConfig() === true;
  const hidden = reduced ? { opacity: 0 } : { opacity: 0, filter: `blur(${BLUR.dissolve}px)` };
  return (
    <AnimatePresence initial={false}>
      {shown && (
        <motion.div
          key="recording"
          role="status"
          aria-label={label}
          className="composer-dictation"
          initial={hidden}
          animate={{ opacity: 1, filter: "blur(0px)" }}
          exit={hidden}
          transition={{ duration: reduced ? MOTION.reduced : MOTION.base, ease: EASE_OUT }}
        >
          <Button
            iconOnly
            shape="circle"
            className="composer-tool-button composer-toolbar-control"
            aria-label={busy ? "Cancel transcription" : "Cancel recording"}
            title="Cancel"
            shortcut="Esc"
            onClick={onCancel}
          >
            <X size={ICON.LG} />
          </Button>
          {children}
          <span className="composer-dictation__stamp">{stamp}</span>
          <Tooltip label="Stop and add the text" shortcut={shortcutCaps("dictate")}>
            <Button
              variant="bare"
              onClick={onStop}
              disabled={busy}
              aria-label="Stop and add the text"
              className="board-composer__send hover:opacity-90 active:scale-[0.97]"
            >
              <Check size={ICON.LG} />
            </Button>
          </Tooltip>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
