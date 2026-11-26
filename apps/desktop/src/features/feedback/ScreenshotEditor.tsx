import {
  AnnotationCanvas,
  AnnotationEditorFrame,
  AnnotationSelection
} from "@/components/layout/Annotation";
import { useRef, useState } from "react";
import { Stack } from "@/components/layout/Layout";
import { Portal } from "@/components/ui/Portal";
import { Button } from "@/components/ui/Button";
import { useOverlayFootprint } from "@/lib/dom/overlayFootprint";
import { REDACTION_FILL } from "@/lib/theme/palettes";

const SCREENSHOT_EDITOR_MODE = { preview: "preview", hide: "hide", crop: "crop" } as const;
type ScreenshotEditorMode = (typeof SCREENSHOT_EDITOR_MODE)[keyof typeof SCREENSHOT_EDITOR_MODE];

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
  const [mode, setMode] = useState<ScreenshotEditorMode>(SCREENSHOT_EDITOR_MODE.preview);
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
      <Portal>
        <AnnotationCanvas ref={canvas}>
          <AnnotationEditorFrame
            mode={mode}
            onPointerDown={(event) => {
              if (mode === SCREENSHOT_EDITOR_MODE.preview) return;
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
              canvas.width = mode === SCREENSHOT_EDITOR_MODE.crop ? width : source.naturalWidth;
              canvas.height = mode === SCREENSHOT_EDITOR_MODE.crop ? height : source.naturalHeight;
              const context = canvas.getContext("2d");
              if (!context) return;
              if (mode === SCREENSHOT_EDITOR_MODE.crop)
                context.drawImage(source, x, y, width, height, 0, 0, width, height);
              else {
                context.drawImage(source, 0, 0);
                context.fillStyle = REDACTION_FILL;
                context.fillRect(x, y, width, height);
              }
              const next = canvas.toDataURL("image/jpeg", 0.85);
              if (mode === SCREENSHOT_EDITOR_MODE.crop) onCrop(next);
              else onRedact(next);
              setMode("preview");
            }}
          >
            <img ref={picture} src={image} draggable={false} alt="The screenshot being edited" />
            {selection && (
              <AnnotationSelection
                box={{
                  x: Math.min(selection.start.x, selection.end.x),
                  y: Math.min(selection.start.y, selection.end.y),
                  width: Math.abs(selection.end.x - selection.start.x),
                  height: Math.abs(selection.end.y - selection.start.y)
                }}
              />
            )}
          </AnnotationEditorFrame>
        </AnnotationCanvas>
      </Portal>
      <Stack row nowrap gap="xs">
        <Button
          size="sm"
          variant="ghost"
          active={mode === SCREENSHOT_EDITOR_MODE.crop}
          onClick={() =>
            setMode(
              mode === SCREENSHOT_EDITOR_MODE.crop
                ? SCREENSHOT_EDITOR_MODE.preview
                : SCREENSHOT_EDITOR_MODE.crop
            )
          }
        >
          Crop
        </Button>
        <Button
          size="sm"
          variant="ghost"
          active={mode === SCREENSHOT_EDITOR_MODE.hide}
          onClick={() =>
            setMode(
              mode === SCREENSHOT_EDITOR_MODE.hide
                ? SCREENSHOT_EDITOR_MODE.preview
                : SCREENSHOT_EDITOR_MODE.hide
            )
          }
        >
          Hide area
        </Button>
        {original !== image && (
          <Button size="sm" variant="ghost" onClick={() => onRedact(original)}>
            Reset
          </Button>
        )}
        <Stack row nowrap push>
          <Button size="sm" onClick={onDone}>
            Save edits
          </Button>
        </Stack>
      </Stack>
    </>
  );
}
