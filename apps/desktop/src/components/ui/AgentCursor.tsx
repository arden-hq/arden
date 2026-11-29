import { Badge } from "@/components/ui/Badge";
import { useRef } from "react";
import { createCursorMotion, cursorTransforms } from "@/lib/motion/cursorMotion";
import { reduceMotion } from "@/lib/motion/reduceMotion";
import { useOnMount } from "@/lib/react/useOnMount";
import { useMirror } from "@/lib/react/useMirror";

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
}): React.JSX.Element {
  const node = useRef<HTMLSpanElement>(null);
  const glyph = useRef<SVGSVGElement>(null);
  const motion = useRef<ReturnType<typeof createCursorMotion> | null>(null);
  const placed = useRef(false);

  useOnMount(() => {
    motion.current = createCursorMotion((state) => {
      const transforms = cursorTransforms(state);
      if (node.current) node.current.style.transform = transforms.node;
      if (glyph.current) glyph.current.style.transform = transforms.glyph;
    }, reduceMotion);
    return () => motion.current?.stop();
  });

  const { width, height } = frame;
  useMirror(
    x,
    (left) => {
      if (!motion.current || width < 1 || height < 1) return;
      if (!placed.current) {
        placed.current = true;
        motion.current.place({ x: left, y });
        return;
      }
      motion.current.moveTo({ x: left, y }, { width, height });
    },
    { restartOn: [y, width, height] }
  );

  return (
    <span
      ref={node}
      className="absolute top-0 left-0 z-[3] size-4.5 pointer-events-none will-change-transform"
      aria-hidden
    >
      <svg
        ref={glyph}
        viewBox="0 0 18 18"
        className="absolute top-0 left-0 size-4.5 origin-[2px_2px] will-change-transform [filter:drop-shadow(0_1px_2px_var(--shade-38))]"
      >
        <path
          d="M2.2 2.2 14.6 7.4A9.5 9.5 0 0 0 7.4 14.6Z"
          className="fill-accent stroke-[color:var(--media-foreground)] [stroke-width:0.9] [stroke-linejoin:round]"
        />
      </svg>
      {label && (
        <span className="absolute top-2.5 left-2.5 whitespace-nowrap">
          <Badge tone="accent" size="xs">
            {label}
          </Badge>
        </span>
      )}
    </span>
  );
}
