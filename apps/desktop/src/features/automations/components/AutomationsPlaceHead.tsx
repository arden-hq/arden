import { afterFrames } from "@/lib/dom/schedule";
import { RailPlaceHead } from "@/components/layout/RailPlace";
import { Button } from "@/components/ui/Button";
import { forwardRef, useRef } from "react";
import { SearchInput } from "@/components/ui/SearchInput";
import { useShortcut } from "@/lib/shell/shortcutLayer";
import { shortcutCaps } from "@/lib/shell/shortcuts";
import { Tooltip } from "@/components/ui/Tooltip";
import { Search, TimeSchedule } from "@/components/icons";
import type { Automation } from "@/api/types";
import { runningSince, waitingOn } from "@/domain/automation/automationFacts";
import { cubicBezierCss, EASE_SNAP, EASE_OUT, MOTION } from "@/lib/motion/tokens";
import { ICON } from "@/lib/theme/icons";
import { reduceMotion } from "@/lib/motion/reduceMotion";
import { useAfterLayout } from "@/lib/react/observeLayout";
import { CSS_BOX_SHADOW } from "@/lib/dom/cssValues";

function automationsStatus(automations: readonly Automation[] | null): {
  text: string;
  tone: "live" | "need" | undefined;
} {
  const all = automations ?? [];
  const names = (rows: readonly Automation[]) =>
    rows.map((row) => row.name?.trim() || "Untitled").join(", ");
  const running = all.filter((row) => runningSince(row) !== null && waitingOn(row) === null);
  if (running.length > 0) return { text: `${names(running)} running`, tone: "live" };
  const waiting = all.filter((row) => waitingOn(row) !== null);
  if (waiting.length > 0)
    return {
      text: `${names(waiting)} ${waiting.length === 1 ? "needs" : "need"} you`,
      tone: "need"
    };
  return { text: "Nothing running", tone: undefined };
}

const ms = (seconds: number) => seconds * 1000;
const reducedMotion = reduceMotion;

type Box = {
  height: string;
  marginBottom: string;
  borderRadius: string;
  backgroundColor: string;
  boxShadow: string;
};
const boxOf = (element: HTMLElement): Box => {
  const style = getComputedStyle(element);
  return {
    height: `${element.getBoundingClientRect().height}px`,
    marginBottom: style.marginBottom,
    borderRadius: style.borderRadius,
    backgroundColor: style.backgroundColor,
    boxShadow:
      style.boxShadow === CSS_BOX_SHADOW.none ? "inset 0 0 0 1px transparent" : style.boxShadow
  };
};
const canAnimate = (element: HTMLElement) =>
  typeof element.animate === "function" && !reducedMotion();

export const AutomationsPlaceHead = forwardRef<
  HTMLDivElement,
  {
    automations: readonly Automation[] | null;
    atHome: boolean;
    onHome: () => void;
    search: string | undefined;
    onSearch: (next: string | undefined) => void;
  }
>(function AutomationsPlaceHead({ automations, atHome, onHome, search, onSearch }, ref) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const box = useRef<HTMLDivElement | null>(null);
  const from = useRef<Box | null>(null);
  const closing = useRef(false);
  const open = search !== undefined;
  const status = automationsStatus(automations);

  useAfterLayout(() => {
    const element = box.current;
    const start = from.current;
    if (!element || !canAnimate(element)) return;
    if (open && start) {
      const end = boxOf(element);
      element.animate([start, end], {
        duration: ms(MOTION.base),
        easing: cubicBezierCss(EASE_SNAP)
      });
      for (const child of element.children) {
        child.animate([{ opacity: 0 }, { opacity: 1 }], {
          duration: ms(MOTION.snap),
          delay: ms(MOTION.fast),
          easing: cubicBezierCss(EASE_OUT),
          fill: "backwards"
        });
      }
      inputRef.current?.focus();
    } else if (!open && start) {
      for (const child of element.children) {
        child.animate([{ opacity: 0 }, { opacity: 1 }], {
          duration: ms(MOTION.snap),
          easing: cubicBezierCss(EASE_OUT)
        });
      }
    }
    from.current = null;
  }, [open]);

  const openSearch = () => {
    if (box.current) from.current = boxOf(box.current);
    onSearch("");
    afterFrames(1, () => inputRef.current?.focus());
  };

  useShortcut("findInAutomations", (event) => {
    event.preventDefault();
    if (open) inputRef.current?.focus();
    else openSearch();
    return true;
  });

  const closeSearch = async () => {
    const element = box.current;
    if (closing.current) return;
    if (element && from.current === null && canAnimate(element)) {
      closing.current = true;
      const pill = {
        height: "3rem",
        marginBottom: "0px",
        borderRadius: getComputedStyle(element).borderRadius,
        backgroundColor: "transparent",
        boxShadow: "inset 0 0 0 1px transparent"
      };
      for (const child of element.children) {
        child.animate([{ opacity: 1 }, { opacity: 0 }], {
          duration: ms(MOTION.snap),
          easing: cubicBezierCss(EASE_OUT),
          fill: "forwards"
        });
      }
      await element
        .animate([boxOf(element), pill], {
          duration: ms(MOTION.base),
          easing: cubicBezierCss(EASE_SNAP),
          fill: "forwards"
        })
        .finished.catch(() => undefined);
      closing.current = false;
      from.current = pill;
    }
    onSearch(undefined);
  };

  return (
    <RailPlaceHead
      ref={ref}
      barRef={box}
      content={
        open
          ? {
              kind: "search",
              children: (
                <SearchInput
                  inputRef={inputRef}
                  value={search}
                  onChange={onSearch}
                  placeholder="Find an automation"
                  onClose={() => void closeSearch()}
                />
              )
            }
          : {
              kind: "heading",
              title: "Automations",
              mark: <TimeSchedule size={ICON.MD} />,
              detail: status.text,
              detailTone: status.tone,
              current: atHome,
              hint: "What changed",
              onClick: onHome
            }
      }
      end={
        open
          ? undefined
          : {
              kind: "icon",
              node: (
                <Tooltip label="Find" shortcut={shortcutCaps("findInAutomations")}>
                  <Button iconOnly size="md" aria-label="Find an automation" onClick={openSearch}>
                    <Search size={ICON.SM} />
                  </Button>
                </Tooltip>
              )
            }
      }
    />
  );
});
