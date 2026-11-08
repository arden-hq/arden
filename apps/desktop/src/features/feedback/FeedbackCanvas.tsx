import { useCallback, useEffect, useRef, useState } from "react";
import { useOverlayFootprint } from "@/lib/dom/overlayStack";
import { fractionOf, regionBetween, type Frame } from "./capture";
import { FeedbackMark } from "./FeedbackMark";
import { FeedbackNoteCard } from "./FeedbackNoteCard";
import type { FeedbackNote, Region } from "./model";

type Point = { x: number; y: number };
const DRAG = 5;

export function FeedbackCanvas({
  image,
  capture,
  notes,
  active,
  disabled,
  canAdd,
  onCreate,
  onActivate,
  onRegion,
  onComment,
  onRemove
}: {
  image: string;
  capture: number;
  notes: FeedbackNote[];
  active: number | undefined;
  disabled?: boolean;
  canAdd: boolean;
  onCreate: (region: Region) => void;
  onActivate: (index: number | undefined) => void;
  onRegion: (index: number, region: Region) => void;
  onComment: (index: number, comment: string) => void;
  onRemove: (index: number) => void;
}): React.JSX.Element {
  const frameRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  useOverlayFootprint(canvasRef, true);
  const [frame, setFrame] = useState<Frame>({ left: 0, top: 0, width: 1, height: 1 });
  const origin = useRef<Point | undefined>(undefined);
  const [drawing, setDrawing] = useState<Region>();
  const measure = useCallback(() => {
    const rect = frameRef.current?.getBoundingClientRect();
    if (rect?.width && rect.height)
      setFrame({ left: rect.left, top: rect.top, width: rect.width, height: rect.height });
  }, []);
  useEffect(() => {
    measure();
    const element = frameRef.current;
    if (!element) return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [measure, image]);
  const placeable = canAdd && !disabled;
  return (
    <div ref={canvasRef} className="feedback-canvas" data-feedback-ui>
      <div
        ref={frameRef}
        className="feedback-frame"
        data-placing={placeable || undefined}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          onActivate(undefined);
          if (!placeable) return;
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          origin.current = { x: event.clientX, y: event.clientY };
        }}
        onPointerMove={(event) => {
          const start = origin.current;
          if (!start) return;
          if (Math.hypot(event.clientX - start.x, event.clientY - start.y) < DRAG) return;
          setDrawing(
            regionBetween(
              fractionOf(frame, start.x, start.y),
              fractionOf(frame, event.clientX, event.clientY)
            )
          );
        }}
        onPointerCancel={() => {
          origin.current = undefined;
          setDrawing(undefined);
        }}
        onPointerUp={(event) => {
          const start = origin.current;
          origin.current = undefined;
          setDrawing(undefined);
          if (!start || !placeable) return;
          const dragged = Math.hypot(event.clientX - start.x, event.clientY - start.y) >= DRAG;
          const end = fractionOf(frame, event.clientX, event.clientY);
          onCreate(
            dragged
              ? regionBetween(fractionOf(frame, start.x, start.y), end)
              : { kind: "point", ...end }
          );
        }}
      >
        <img
          src={image}
          alt="The screen this feedback is about"
          draggable={false}
          onLoad={measure}
        />
        {drawing && (
          <div
            className="feedback-pending"
            style={{
              left: `${drawing.x * 100}%`,
              top: `${drawing.y * 100}%`,
              width: `${(drawing.kind === "area" ? drawing.width : 0) * 100}%`,
              height: `${(drawing.kind === "area" ? drawing.height : 0) * 100}%`
            }}
          />
        )}
        {notes.map((note, index) =>
          note.capture !== capture ? null : (
            <FeedbackMark
              key={index}
              region={note.region}
              number={index + 1}
              frame={frame}
              active={active === index}
              disabled={disabled}
              onActivate={() => onActivate(index)}
              onChange={(region) => onRegion(index, region)}
              onCommit={(region) => onRegion(index, region)}
            />
          )
        )}
        {notes.map((note, index) =>
          note.capture !== capture ? null : (
            <FeedbackNoteCard
              key={index}
              note={note}
              number={index + 1}
              active={active === index}
              disabled={disabled}
              onActivate={() => onActivate(index)}
              onChange={(comment) => onComment(index, comment)}
              onRemove={() => onRemove(index)}
              onDone={() => onActivate(undefined)}
            />
          )
        )}
      </div>
    </div>
  );
}
