import type { JSX, ReactNode } from "react";
import clsx from "clsx";
import { AnimatePresence, motion, useReducedMotionConfig } from "motion/react";
import { Check, X } from "@/components/icons";
import { Button } from "@/components/ui/Button";
import { Tooltip } from "@/components/ui/Tooltip";
import { shortcutCaps } from "@/lib/shell/shortcuts";
import { ICON } from "@/lib/theme/icons";
import { BLUR, EASE_OUT, MOTION } from "@/lib/motion/tokens";
import { withCssVars } from "@/lib/dom/cssVars";

const COMPOSER_TEXT_INSET_START =
  "calc(var(--composer-controls-inset) + (var(--control-size-md) - var(--composer-control-glyph)) / 2 + var(--glyph-bearing))";
const COMPOSER_TEXT_INSET_END =
  "calc(var(--composer-controls-inset) + (var(--control-size-md) - var(--composer-end-glyph)) / 2 + var(--composer-end-bearing))";
const COMPOSER_OVERLAY_START =
  "calc(var(--composer-controls-inset) + var(--control-size-md) + var(--composer-controls-gap))";

const composerBaseMetrics = withCssVars({
  "--composer-control-glyph": `${ICON.LG}px`,
  "--composer-stop-glyph": `${ICON.SM}px`,
  "--composer-controls-inset": "var(--space-1-5)",
  "--composer-controls-gap": "var(--space-1-5)",
  "--composer-end-bearing": "var(--glyph-bearing)",
  "--composer-end-glyph": "var(--composer-control-glyph)",
  "--composer-text-inset-start": COMPOSER_TEXT_INSET_START,
  "--composer-text-inset-end": COMPOSER_TEXT_INSET_END,
  "--composer-overlay-start": COMPOSER_OVERLAY_START,
  "--composer-overlay-end": "var(--composer-overlay-start)"
});

const composerCaptureMetrics = withCssVars({
  "--composer-control-glyph": `${ICON.LG}px`,
  "--composer-stop-glyph": `${ICON.SM}px`,
  "--composer-controls-inset": "0px",
  "--composer-controls-gap": "var(--space-1)",
  "--composer-end-bearing": "var(--glyph-bearing)",
  "--composer-end-glyph": "var(--composer-control-glyph)",
  "--composer-text-inset-start": "var(--space-5)",
  "--composer-text-inset-end": "var(--space-3)",
  "--composer-overlay-start": COMPOSER_OVERLAY_START,
  "--composer-overlay-end": "var(--composer-overlay-start)"
});

type ComposerLayoutRole = "full" | "compact" | "compact-inline" | "capture";

function roleLayoutClass(role: ComposerLayoutRole): string {
  if (role === "compact-inline") {
    return String.raw`flex-row items-center [&>.height-glide]:flex-1 [&>.height-glide]:min-w-0 [&_.board-composer\_\_input-row]:flex-1 [&_.board-composer\_\_input-row]:min-w-0 [&_.board-composer\_\_input-row]:min-h-0 [&_.board-composer\_\_input-row]:py-2 [&_.board-composer\_\_input-row]:px-[var(--composer-text-inset-start)] [&_.board-composer\_\_input-row]:pe-[var(--composer-text-inset-end)] [&>.board-composer\_\_tools]:!h-auto [&>.board-composer\_\_tools]:flex-none [&_.composer-controls\_\_space]:hidden`;
  }
  if (role === "compact") {
    return String.raw`[&_.board-composer\_\_input-row]:min-h-0 [&_.board-composer\_\_input-row]:py-2 [&_.board-composer\_\_input-row]:ps-[var(--composer-text-inset-start)] [&_.board-composer\_\_input-row]:pe-[var(--composer-text-inset-end)]`;
  }
  if (role === "capture") {
    return String.raw`[&>.inline-error]:pt-2 [&>.inline-error]:pe-[var(--composer-text-inset-end)] [&>.inline-error]:pb-0 [&>.inline-error]:ps-[var(--composer-text-inset-start)] [&>.board-composer\_\_input-row]:min-h-14 [&>.board-composer\_\_input-row]:flex-none [&>.board-composer\_\_input-row]:items-center [&>.board-composer\_\_input-row]:gap-2 [&>.board-composer\_\_input-row]:py-0 [&>.board-composer\_\_input-row]:pe-[var(--composer-text-inset-end)] [&>.board-composer\_\_input-row]:ps-[var(--composer-text-inset-start)] [&_.board-composer\_\_plain-input]:py-1 [&_.composer-controls\_\_space]:hidden`;
  }
  return "has-[.composer-controls>.toolbar>.composer-toolbar-control:not(:first-child)]:[--composer-overlay-end:calc(var(--composer-overlay-start)+var(--control-size-md)+var(--composer-controls-gap))]";
}

const COMPOSER_SHARED_CLASS =
  String.raw`flex flex-col min-w-0 has-[.board-composer\_\_send[data-mode="stop"]]:[--composer-end-glyph:var(--composer-stop-glyph)] has-[.board-composer\_\_send_svg[data-bearing="4"]:not([data-glyph-hidden]_*)]:[--composer-end-bearing:var(--control-bearing-four)] has-[.board-composer\_\_send_svg[data-bearing="6"]:not([data-glyph-hidden]_*)]:[--composer-end-bearing:var(--control-bearing-six)] [&_.board-composer\_\_body_.board-composer\_\_input-row]:min-w-0 [&_.board-composer\_\_body_.board-composer\_\_input-row]:[transition:padding-inline_var(--composer-motion-duration)_var(--smooth-out)] [&_.board-composer\_\_body_.board-composer\_\_input-row]:ps-[var(--composer-text-start,var(--composer-overlay-start))] [&_.board-composer\_\_body_.board-composer\_\_input-row]:pe-[var(--composer-text-end,var(--composer-overlay-end))] [&_.board-composer\_\_body>.composer-controls]:absolute [&_.board-composer\_\_body>.composer-controls]:inset-x-0 [&_.board-composer\_\_body>.composer-controls]:bottom-0 [&_.board-composer\_\_body>.composer-controls]:h-[var(--composer-rest-h)] [&_.board-composer\_\_body>.composer-controls]:pointer-events-none [&_.board-composer\_\_body>.composer-controls_:is(.composer-toolbar-control,.board-composer\_\_send,.composer-dictation)]:pointer-events-auto [&_.board-composer\_\_body[data-expanded]]:pb-[var(--composer-rest-h)] [&_.board-composer\_\_body[data-expanded]_.board-composer\_\_input-row]:min-h-0 [&_.board-composer\_\_body[data-expanded]_.board-composer\_\_input-row]:pb-0 [&_.board-composer\_\_body[data-wide]_.board-composer\_\_input-row]:ps-[var(--composer-text-inset-start)] [&_.board-composer\_\_body[data-wide]_.board-composer\_\_input-row]:pe-[var(--composer-text-inset-end)] [&_.board-composer\_\_body[data-wide]_.board-composer\_\_input-row]:[clip-path:inset(0_0_max(0px,calc(100%-var(--composer-text-room,100%)))_0)] [&_.board-composer\_\_plain-input]:max-h-35 [&_.composer-toolbar-control]:size-[var(--control-size-md)] [&_.composer-toolbar-control]:min-w-[var(--control-size-md)] [&_.composer-toolbar-control]:min-h-[var(--control-size-md)] [&_.composer-toolbar-control]:rounded-icon [&_.board-composer\_\_send]:size-[var(--control-size-md)] [&_.board-composer\_\_send]:min-w-[var(--control-size-md)] [&_.board-composer\_\_send]:min-h-[var(--control-size-md)] [&_.board-composer\_\_send]:rounded-icon [&_.composer-dictated]:animate-[fadeIn_var(--motion-sheet)_var(--smooth-out)_both]`;

export function ComposerLayout({
  role,
  children
}: {
  role: ComposerLayoutRole;
  children: ReactNode;
}): JSX.Element {
  return (
    <div
      className={clsx(COMPOSER_SHARED_CLASS, roleLayoutClass(role))}
      data-composer-layout={role}
      style={role === "capture" ? composerCaptureMetrics : composerBaseMetrics}
    >
      {children}
    </div>
  );
}

export function ComposerInputRow({ children }: { children: ReactNode }): JSX.Element {
  return (
    <div className="board-composer__input-row flex items-start min-h-[var(--composer-rest-h)] py-[calc((var(--composer-rest-h)-var(--text-body)*var(--leading-body))/2)] ps-[var(--composer-text-inset-start)] pe-[var(--composer-text-inset-end)]">
      {children}
    </div>
  );
}

export function ComposerPrelude({ children }: { children: ReactNode }): JSX.Element {
  return (
    <div className='flex flex-col [&>.board-composer\_\_rail]:ps-[var(--composer-text-inset-start)] [&>.board-composer\_\_rail]:pe-[var(--composer-controls-inset)] [&>.board-composer\_\_rail[data-lead="glyph"]]:ps-[calc(var(--composer-text-inset-start)-var(--glyph-bearing))] [&>.board-composer\_\_rail[data-tone="accent"]]:py-1.5 [&>.board-composer\_\_rail[data-tone="accent"]]:rounded-t-panel [&>.board-composer\_\_rail:not([data-tone="accent"])]:pt-2.5 [&_.board-composer\_\_images]:flex [&_.board-composer\_\_images]:flex-wrap [&_.board-composer\_\_images]:items-center [&_.board-composer\_\_images]:gap-2 [&>:is(.board-composer\_\_images,.composer-status)]:mt-2 [&>:is(.board-composer\_\_images,.composer-status)]:ms-[var(--composer-text-inset-start)] [&>:is(.board-composer\_\_images,.composer-status)]:me-[var(--composer-text-inset-end)]'>
      {children}
    </div>
  );
}

export function ComposerFoot({ children }: { children: ReactNode }): JSX.Element {
  return (
    <div
      className="flex flex-col flex-none min-w-0 gap-1.5 pt-0 px-[var(--surface-inset,var(--space-2))] pb-[var(--surface-inset,var(--space-2))] [&>:is(.inline-error,.composer-attachments)]:ms-[var(--composer-text-inset-start)] [&>:is(.inline-error,.composer-attachments)]:me-[var(--composer-text-inset-end)]"
      style={composerBaseMetrics}
    >
      {children}
    </div>
  );
}

export function ComposerAttachments({ children }: { children: ReactNode }): JSX.Element {
  return <div className="composer-attachments flex flex-wrap gap-1.5">{children}</div>;
}

export function ComposerStack({ children }: { children: ReactNode }): JSX.Element {
  return <div className="relative pb-[var(--sidebar-edge)] pointer-events-auto">{children}</div>;
}

export function ComposerWrap({ children }: { children: ReactNode }): JSX.Element {
  return (
    <div className='relative [container-type:inline-size] reading-column [&_.board-composer[data-size="compact"]_.composer-controls]:opacity-0 [&_.board-composer[data-size="compact"]_.composer-controls]:blur-[2px] [&_.board-composer[data-size="compact"]_.composer-controls]:transition-[opacity,filter] [&_.board-composer[data-size="compact"]_.composer-controls]:duration-[var(--motion-base)] [&_.board-composer[data-size="compact"]_.composer-controls]:ease-[var(--smooth-out)] [&_.board-composer[data-size="compact"][data-state="card"]_.composer-controls]:opacity-100 [&_.board-composer[data-size="compact"][data-state="card"]_.composer-controls]:blur-none'>
      {children}
    </div>
  );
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
          className="composer-dictation absolute z-[1] inset-0 flex items-center gap-2 p-[var(--composer-controls-inset)] bg-[var(--card)] text-muted [font:var(--type-control)] tabular-nums whitespace-nowrap [&>:is(.composer-toolbar-control,.board-composer\_\_send)]:flex-none [&>canvas]:block [&>canvas]:flex-1 [&>canvas]:min-w-0 [&>canvas]:h-[var(--control-size-md)] [&>canvas]:text-ink-soft"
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
          <span className="flex-none min-w-[2.25em] text-right">{stamp}</span>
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
