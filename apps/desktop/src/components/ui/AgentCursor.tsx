import { useEffect, useRef } from "react";
import { createCursorMotion, cursorTransforms } from "@/lib/motion/cursorMotion";
import { reduceMotion } from "@/lib/motion/reduceMotion";

export function AgentCursor({
  x,
  y,
  frame,
  label
}: {
  x: number;
  y: number;
  frame: { width: number; height: number };
  label?: string | null;
}) {
  const node = useRef<HTMLSpanElement>(null);
  const glyph = useRef<SVGSVGElement>(null);
  const motion = useRef<ReturnType<typeof createCursorMotion> | null>(null);
  const placed = useRef(false);

  useEffect(() => {
    motion.current = createCursorMotion((state) => {
      const transforms = cursorTransforms(state);
      if (node.current) node.current.style.transform = transforms.node;
      if (glyph.current) glyph.current.style.transform = transforms.glyph;
    }, reduceMotion);
    return () => motion.current?.stop();
  }, []);

  const { width, height } = frame;
  useEffect(() => {
    if (!motion.current || width < 1 || height < 1) return;
    if (!placed.current) {
      placed.current = true;
      motion.current.place({ x, y });
      return;
    }
    motion.current.moveTo({ x, y }, { width, height });
  }, [x, y, width, height]);

  return (
    <span ref={node} className="browser-cursor" aria-hidden>
      <svg ref={glyph} viewBox="0 0 18 18">
        <path d="M2.2 2.2 14.6 7.4A9.5 9.5 0 0 0 7.4 14.6Z" />
      </svg>
      {label && <span className="browser-cursor__tag">{label}</span>}
    </span>
  );
}
