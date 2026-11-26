import type { CSSProperties } from "react";
import {
  measureElement,
  type ElementMetrics,
  GAP_STRIP_AXIS
} from "@/features/inspect/lib/measure";

type ColorVarStyle = CSSProperties & { "--inspect-color": string; "--inspect-radius": string };

export interface InspectTarget {
  el: Element;
  color: string;
  pinned: boolean;
}

export function InspectOverlay({
  targets,
  centers
}: {
  targets: InspectTarget[];
  centers: boolean;
}): React.JSX.Element {
  return (
    <div data-inspect-ui className="inspect-overlay">
      {targets.map((target) => (
        <InspectTargetView
          key={target.pinned ? elementKey(target.el) : "__hover__"}
          target={target}
          centers={centers}
        />
      ))}
    </div>
  );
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

function InspectTargetView({ target, centers }: { target: InspectTarget; centers: boolean }) {
  const metrics = measureElement(target.el);
  const { rect } = metrics;
  const style: ColorVarStyle = {
    "--inspect-color": target.color,
    "--inspect-radius": metrics.borderRadius
  };

  return (
    <div className="inspect-target" style={style} data-inspect-ui>
      <Guides rect={rect} centers={centers} />
      <div
        className="inspect-box"
        style={{
          left: rect.left,
          top: rect.top,
          width: rect.width,
          height: rect.height
        }}
      />
      <PaddingStrips metrics={metrics} />
      <GapStrips metrics={metrics} />
    </div>
  );
}

function Guides({ rect, centers }: { rect: DOMRect; centers: boolean }) {
  return (
    <>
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
    </>
  );
}

function PaddingStrips({ metrics }: { metrics: ElementMetrics }) {
  const { rect, padding } = metrics;
  const strips: {
    key: string;
    left: number;
    top: number;
    width: number;
    height: number;
    label: string;
  }[] = [];
  if (padding.top > 0) {
    strips.push({
      key: "t",
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: padding.top,
      label: `${padding.top}`
    });
  }
  if (padding.bottom > 0) {
    strips.push({
      key: "b",
      left: rect.left,
      top: rect.bottom - padding.bottom,
      width: rect.width,
      height: padding.bottom,
      label: `${padding.bottom}`
    });
  }
  if (padding.left > 0) {
    strips.push({
      key: "l",
      left: rect.left,
      top: rect.top,
      width: padding.left,
      height: rect.height,
      label: `${padding.left}`
    });
  }
  if (padding.right > 0) {
    strips.push({
      key: "r",
      left: rect.right - padding.right,
      top: rect.top,
      width: padding.right,
      height: rect.height,
      label: `${padding.right}`
    });
  }
  return (
    <>
      {strips.map((s) => (
        <div
          key={s.key}
          className="inspect-padding-strip"
          style={{ left: s.left, top: s.top, width: s.width, height: s.height }}
        >
          {s.width > 20 && s.height > 14 && (
            <span className="inspect-strip-label">{Number(Number(s.label).toFixed(2))}</span>
          )}
        </div>
      ))}
    </>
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
          {(g.axis === GAP_STRIP_AXIS.row ? g.rect.width > 18 : g.rect.height > 14) && (
            <span className="inspect-strip-label">{Number(g.size.toFixed(2))}</span>
          )}
        </div>
      ))}
    </>
  );
}
