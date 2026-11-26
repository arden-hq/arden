import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/Button";
import { useOverlayFootprint } from "@/lib/dom/overlayFootprint";

type Point = { x: number; y: number };

export function ScreenshotEditor({
  image,
  onCrop,
  onRedact,
  onDone
}: {
  image: string;
  onCrop: (image: string) => void;
  onRedact: (image: string) => void;
  onDone: () => void;
}): React.JSX.Element {
  const [mode, setMode] = useState<"preview" | "crop" | "hide">("preview");
  const [selection, setSelection] = useState<{ start: Point; end: Point }>();
  const [original] = useState(image);
  const picture = useRef<HTMLImageElement>(null);
  const canvas = useRef<HTMLDivElement>(null);
  useOverlayFootprint(canvas, true);
  function point(x: number, y: number): Point {
    const rect = picture.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return {
      x: Math.max(0, Math.min(1, (x - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (y - rect.top) / rect.height))
    };
  }
  return (
    <>
      {createPortal(
        <div ref={canvas} className="feedback-canvas" data-feedback-ui>
          <div
            className="feedback-frame feedback-editor"
            data-mode={mode}
            onPointerDown={(event) => {
              if (mode === "preview") return;
              event.preventDefault();
              event.currentTarget.setPointerCapture(event.pointerId);
              const start = point(event.clientX, event.clientY);
              setSelection({ start, end: start });
            }}
            onPointerMove={(event) => {
              if (selection)
                setSelection({ ...selection, end: point(event.clientX, event.clientY) });
            }}
            onPointerCancel={() => setSelection(undefined)}
            onPointerUp={(event) => {
              if (!selection || !picture.current) return;
              const source = picture.current;
              const end = point(event.clientX, event.clientY);
              const x = Math.round(Math.min(selection.start.x, end.x) * source.naturalWidth);
              const y = Math.round(Math.min(selection.start.y, end.y) * source.naturalHeight);
              const width = Math.round(Math.abs(end.x - selection.start.x) * source.naturalWidth);
              const height = Math.round(Math.abs(end.y - selection.start.y) * source.naturalHeight);
              setSelection(undefined);
              if (width < 3 || height < 3) return;
              const canvas = document.createElement("canvas");
              canvas.width = mode === "crop" ? width : source.naturalWidth;
              canvas.height = mode === "crop" ? height : source.naturalHeight;
              const context = canvas.getContext("2d");
              if (!context) return;
              if (mode === "crop")
                context.drawImage(source, x, y, width, height, 0, 0, width, height);
              else {
                context.drawImage(source, 0, 0);
                context.fillStyle = "#171717";
                context.fillRect(x, y, width, height);
              }
              const next = canvas.toDataURL("image/jpeg", 0.85);
              if (mode === "crop") onCrop(next);
              else onRedact(next);
              setMode("preview");
            }}
          >
            <img ref={picture} src={image} draggable={false} alt="The screenshot being edited" />
            {selection && (
              <div
                className="feedback-editor-selection"
                style={{
                  left: `${Math.min(selection.start.x, selection.end.x) * 100}%`,
                  top: `${Math.min(selection.start.y, selection.end.y) * 100}%`,
                  width: `${Math.abs(selection.end.x - selection.start.x) * 100}%`,
                  height: `${Math.abs(selection.end.y - selection.start.y) * 100}%`
                }}
              />
            )}
          </div>
        </div>,
        document.body
      )}
      <div className="feedback-editor-actions">
        <Button
          size="sm"
          variant="ghost"
          active={mode === "crop"}
          onClick={() => setMode(mode === "crop" ? "preview" : "crop")}
        >
          Crop
        </Button>
        <Button
          size="sm"
          variant="ghost"
          active={mode === "hide"}
          onClick={() => setMode(mode === "hide" ? "preview" : "hide")}
        >
          Hide area
        </Button>
        {original !== image && (
          <Button size="sm" variant="ghost" onClick={() => onRedact(original)}>
            Reset
          </Button>
        )}
        <Button size="sm" onClick={onDone}>
          Save edits
        </Button>
      </div>
    </>
  );
}
