import { useRef, useState, type CSSProperties } from "react";
import { Stack } from "@/components/layout/Layout";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { ListRow } from "@/components/ui/ListRow";
import { Portal } from "@/components/ui/Portal";
import { ReanchorOnViewport } from "@/components/ui/ReanchorOnViewport";
import { createTabs } from "@/components/ui/Tabs";
import { Toolbar } from "@/components/ui/Toolbar";
import {
  measureElement,
  resolveInspectTarget,
  type ElementMetrics,
  type InspectMode
} from "@/features/inspect/lib/inspect";
import { useOverlayFootprint } from "@/lib/dom/overlayFootprint";
import { useEventListener } from "@/lib/react/useEventListener";
import { useOnMount } from "@/lib/react/useOnMount";
import { INSPECT_HOVER_COLOUR, INSPECT_PIN_COLOURS } from "@/lib/theme/palettes";

const { Tabs, Tab } = createTabs<InspectMode>();

type ColorVarStyle = CSSProperties & { "--inspect-color": string; "--inspect-radius": string };

interface InspectTarget {
  el: Element;
  color: string;
  pinned: boolean;
}

const keys = new WeakMap<Element, string>();
let nextKey = 0;
function elementKey(el: Element): string {
  let key = keys.get(el);
  if (!key) {
    key = `inspect-${nextKey++}`;
    keys.set(el, key);
  }
  return key;
}

export function Inspect({
  onClose,
  controlsVisible = true
}: {
  onClose: () => void;
  controlsVisible?: boolean;
}): React.JSX.Element | null {
  const [hoverEl, setHoverEl] = useState<Element | null>(null);
  const [pins, setPins] = useState<{ el: Element; color: string }[]>([]);
  const [mode, setMode] = useState<InspectMode>("control");
  const [centers, setCenters] = useState(false);
  const [showType, setShowType] = useState(false);
  const [, forceRemeasure] = useState(0);
  const controls = useRef<HTMLDivElement>(null);
  useOverlayFootprint(controls, controlsVisible);

  useOnMount(() => {
    document.body.classList.add("inspect-active");
    return () => document.body.classList.remove("inspect-active");
  });

  useEventListener(window, "mousemove", (e) => {
    const el = document.elementFromPoint(e.clientX, e.clientY);
    if (el?.closest("[data-inspect-ui]")) return;
    setHoverEl(el && el !== document.body && el !== document.documentElement ? el : null);
  });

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
          {
            el: target,
            color:
              INSPECT_PIN_COLOURS[prev.length % INSPECT_PIN_COLOURS.length] ??
              INSPECT_PIN_COLOURS[0]
          }
        ];
      });
    } else {
      setPins([{ el: target, color: INSPECT_PIN_COLOURS[0] }]);
    }
  };
  useEventListener(window, "click", pinTarget, { capture: true });
  useEventListener(
    window,
    "keydown",
    (e) => {
      if (e.key === "Enter" || e.key === " ") pinTarget(e);
    },
    { capture: true }
  );

  const targets: InspectTarget[] = pins
    .filter((p) => p.el.isConnected)
    .map((p) => ({ el: resolveInspectTarget(p.el, mode), color: p.color, pinned: true }))
    .filter((p, index, all) => all.findIndex((other) => other.el === p.el) === index);
  const hovered = hoverEl?.isConnected ? resolveInspectTarget(hoverEl, mode) : undefined;
  if (hovered && !targets.some((p) => p.el === hovered)) {
    targets.push({ el: hovered, color: INSPECT_HOVER_COLOUR, pinned: false });
  }
  const typeTarget = pins.at(-1)?.el ?? hoverEl;
  const type = showType && typeTarget?.isConnected ? getComputedStyle(typeTarget) : undefined;

  return (
    <>
      <ReanchorOnViewport onReposition={() => forceRemeasure((n) => n + 1)} />
      <Portal into="app">
        <div data-overlay-layer="inspect" data-inspect-ui>
          <div data-inspect-ui className="inspect-overlay">
            {targets.map((target) => (
              <InspectTargetView
                key={target.pinned ? elementKey(target.el) : "__hover__"}
                target={target}
                centers={centers}
              />
            ))}
          </div>
        </div>
      </Portal>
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

function InspectTargetView({ target, centers }: { target: InspectTarget; centers: boolean }) {
  const metrics = measureElement(target.el);
  const { rect, padding } = metrics;
  const style: ColorVarStyle = {
    "--inspect-color": target.color,
    "--inspect-radius": metrics.borderRadius
  };
  const paddingStrips = [
    padding.top > 0
      ? {
          key: "t",
          left: rect.left,
          top: rect.top,
          width: rect.width,
          height: padding.top,
          val: padding.top
        }
      : null,
    padding.bottom > 0
      ? {
          key: "b",
          left: rect.left,
          top: rect.bottom - padding.bottom,
          width: rect.width,
          height: padding.bottom,
          val: padding.bottom
        }
      : null,
    padding.left > 0
      ? {
          key: "l",
          left: rect.left,
          top: rect.top,
          width: padding.left,
          height: rect.height,
          val: padding.left
        }
      : null,
    padding.right > 0
      ? {
          key: "r",
          left: rect.right - padding.right,
          top: rect.top,
          width: padding.right,
          height: rect.height,
          val: padding.right
        }
      : null
  ].filter((s): s is NonNullable<typeof s> => s !== null);

  return (
    <div className="inspect-target" style={style} data-inspect-ui>
      <span className="inspect-guide" data-axis="x" style={{ left: rect.left }} />
      <span className="inspect-guide" data-axis="x" style={{ left: rect.right }} />
      <span className="inspect-guide" data-axis="y" style={{ top: rect.top }} />
      <span className="inspect-guide" data-axis="y" style={{ top: rect.bottom }} />
      {centers && (
        <>
          <span
            className="inspect-guide"
            data-axis="x"
            data-center
            style={{ left: rect.left + rect.width / 2 }}
          />
          <span
            className="inspect-guide"
            data-axis="y"
            data-center
            style={{ top: rect.top + rect.height / 2 }}
          />
        </>
      )}
      <div
        className="inspect-box"
        style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}
      />
      {paddingStrips.map((s) => (
        <div
          key={s.key}
          className="inspect-padding-strip"
          style={{ left: s.left, top: s.top, width: s.width, height: s.height }}
        >
          {s.width > 20 && s.height > 14 && (
            <span className="inspect-strip-label">{Number(s.val.toFixed(2))}</span>
          )}
        </div>
      ))}
      <GapStrips metrics={metrics} />
    </div>
  );
}

function GapStrips({ metrics }: { metrics: ElementMetrics }) {
  return (
    <>
      {metrics.gap.map((g, i) => (
        <div
          key={i}
          className="inspect-gap-strip"
          style={{ left: g.rect.left, top: g.rect.top, width: g.rect.width, height: g.rect.height }}
        >
          {(g.axis === "row" ? g.rect.width > 18 : g.rect.height > 14) && (
            <span className="inspect-strip-label">{Number(g.size.toFixed(2))}</span>
          )}
        </div>
      ))}
    </>
  );
}
