import { Stack } from "@/components/layout/Layout";
import { ListRow } from "@/components/ui/ListRow";
import { Toolbar } from "@/components/ui/Toolbar";
import { Button } from "@/components/ui/Button";
import { createTabs } from "@/components/ui/Tabs";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Checkbox } from "@/components/ui/Checkbox";
import { InspectOverlay, type InspectTarget } from "@/features/inspect/components/InspectOverlay";
import { useReanchor } from "@/hooks/useReanchor";
import { useOverlayFootprint } from "@/lib/dom/overlayStack";
import { resolveInspectTarget, type InspectMode } from "@/features/inspect/lib/target";

const { Tabs, Tab } = createTabs<InspectMode>();

interface Pin {
  el: Element;
  color: string;
}

const PALETTE = ["#168cff", "#a855f7", "#16a36a", "#f97316", "#e5484d", "#eab308"] as const;
const HOVER_COLOR = "#94a3b8";

export function Inspect({
  onClose,
  controlsVisible = true
}: {
  onClose: () => void;
  controlsVisible?: boolean;
}) {
  const [hoverEl, setHoverEl] = useState<Element | null>(null);
  const [pins, setPins] = useState<Pin[]>([]);
  const [mode, setMode] = useState<InspectMode>("control");
  const [centers, setCenters] = useState(false);
  const [showType, setShowType] = useState(false);
  const [, forceRemeasure] = useState(0);
  const controls = useRef<HTMLDivElement>(null);
  useOverlayFootprint(controls, controlsVisible);

  useEffect(() => {
    document.body.classList.add("inspect-active");

    const onMove = (e: MouseEvent) => {
      const el = document.elementFromPoint(e.clientX, e.clientY);
      if (el?.closest("[data-inspect-ui]")) return;
      setHoverEl(el && el !== document.body && el !== document.documentElement ? el : null);
    };

    const pinTarget = (e: MouseEvent | KeyboardEvent) => {
      const target = e.target;
      if (!(target instanceof Element) || target.closest("[data-inspect-ui]")) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.shiftKey) {
        setPins((prev) => {
          const idx = prev.findIndex(
            (p) => resolveInspectTarget(p.el, mode) === resolveInspectTarget(target, mode)
          );
          if (idx >= 0) return prev.filter((_, i) => i !== idx);
          return [
            ...prev,
            { el: target, color: PALETTE[prev.length % PALETTE.length] ?? PALETTE[0] }
          ];
        });
      } else {
        setPins([{ el: target, color: PALETTE[0] }]);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Enter" || e.key === " ") pinTarget(e);
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("click", pinTarget, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.body.classList.remove("inspect-active");
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("click", pinTarget, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [mode]);

  useReanchor({ active: true, onReposition: () => forceRemeasure((n) => n + 1) });

  const root = document.querySelector("#app");
  if (!root) return null;

  const targets: InspectTarget[] = pins
    .filter((p) => p.el.isConnected)
    .map((p) => ({ el: resolveInspectTarget(p.el, mode), color: p.color, pinned: true }))
    .filter((p, index, all) => all.findIndex((other) => other.el === p.el) === index);
  const hovered = hoverEl?.isConnected ? resolveInspectTarget(hoverEl, mode) : undefined;
  if (hovered && !targets.some((p) => p.el === hovered)) {
    targets.push({ el: hovered, color: HOVER_COLOR, pinned: false });
  }
  const typeTarget = pins.at(-1)?.el ?? hoverEl;
  const type = showType && typeTarget?.isConnected ? getComputedStyle(typeTarget) : undefined;

  return (
    <>
      {createPortal(
        <div data-overlay-layer="inspect" data-inspect-ui>
          <InspectOverlay targets={targets} centers={centers} />
        </div>,
        root
      )}
      <Stack ref={controls} data-inspect-ui role="group" aria-label="Inspect controls">
        <Tabs variant="segmented" size="sm" label="Inspect target" value={mode} onChange={setMode}>
          <Tab value="control">Control</Tab>
          <Tab value="icon">Icon</Tab>
          <Tab value="element">Element</Tab>
        </Tabs>
        <ListRow
          as="label"
          hang
          label="Centers"
          end={{
            kind: "switch",
            node: <Checkbox aria-label="Centers" checked={centers} onChange={setCenters} />
          }}
        />
        <ListRow
          as="label"
          hang
          label="Type"
          end={{
            kind: "switch",
            node: <Checkbox aria-label="Type" checked={showType} onChange={setShowType} />
          }}
        />
        <Toolbar align="text" label="Guide actions">
          <Button
            size="sm"
            onClick={() => {
              setPins([]);
              setHoverEl(null);
            }}
          >
            Clear
          </Button>
          <Button size="sm" variant="ghost" onClick={onClose}>
            Turn off guides
          </Button>
        </Toolbar>
        {type && (
          <output className="inspect-type">
            {type.fontFamily.split(",")[0]?.replaceAll('"', "")}, {type.fontSize} /{" "}
            {type.lineHeight}, {type.fontWeight}
          </output>
        )}
      </Stack>
    </>
  );
}
