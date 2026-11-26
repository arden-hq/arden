import type { ComponentPropsWithoutRef, PointerEventHandler, ReactNode, Ref } from "react";
import { Button } from "@/components/ui/Button";
import {
  annotationPlacement,
  type AnnotationBox,
  type AnnotationSide
} from "./annotationPlacement";
import "./annotation.css";

export type AnnotationHandle = "nw" | "ne" | "sw" | "se";

type GripHandlers = Pick<
  ComponentPropsWithoutRef<"span">,
  "onPointerDown" | "onPointerMove" | "onPointerUp" | "onPointerCancel"
>;

type PointerHandlersOf<Target extends HTMLElement> = {
  readonly onPointerDown?: PointerEventHandler<Target> | undefined;
  readonly onPointerMove?: PointerEventHandler<Target> | undefined;
  readonly onPointerUp?: PointerEventHandler<Target> | undefined;
  readonly onPointerCancel?: PointerEventHandler<Target> | undefined;
};

type PointerHandlers = PointerHandlersOf<HTMLButtonElement>;

export function AnnotationCanvas({
  ref,
  children
}: {
  readonly ref?: Ref<HTMLDivElement>;
  readonly children: ReactNode;
}): React.JSX.Element {
  return (
    <div ref={ref} className="feedback-canvas" data-feedback-ui>
      {children}
    </div>
  );
}

export function AnnotationPending({ box }: { readonly box: AnnotationBox }): React.JSX.Element {
  return <div className="feedback-pending" style={annotationPlacement(box)} />;
}

export function AnnotationMark({
  box,
  number,
  active,
  disabled,
  label,
  grip,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  onKeyDown
}: PointerHandlers &
  Pick<ComponentPropsWithoutRef<"button">, "onKeyDown"> & {
    readonly box: AnnotationBox;
    readonly number: number;
    readonly active: boolean;
    readonly disabled?: boolean | undefined;
    readonly label: string;
    readonly grip: (handle: AnnotationHandle) => GripHandlers;
  }): React.JSX.Element {
  const area = "width" in box;
  return (
    <Button
      variant="bare"
      data-feedback-ui
      data-active={active || undefined}
      className={area ? "feedback-mark feedback-mark-area" : "feedback-mark feedback-mark-point"}
      style={annotationPlacement(box)}
      tabIndex={disabled ? -1 : 0}
      aria-label={label}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onKeyDown={onKeyDown}
    >
      <span className="feedback-mark-number">{number}</span>
      {area &&
        active &&
        (["nw", "ne", "sw", "se"] as const).map((handle) => (
          <span
            key={handle}
            className="feedback-mark-grip"
            data-handle={handle}
            {...grip(handle)}
          />
        ))}
    </Button>
  );
}

export function AnnotationNote({
  place,
  active,
  children
}: {
  readonly place: { readonly x: number; readonly y: number; readonly where: AnnotationSide };
  readonly active: boolean;
  readonly children: ReactNode;
}): React.JSX.Element {
  return (
    <div
      className="feedback-note"
      data-feedback-ui
      data-active={active || undefined}
      data-place={place.where}
      data-escape-scope
      style={annotationPlacement(place)}
      onPointerDown={(event) => event.stopPropagation()}
    >
      {children}
    </div>
  );
}

export function AnnotationNoteRead({
  comment,
  onActivate
}: {
  readonly comment: string;
  readonly onActivate: () => void;
}): React.JSX.Element {
  return (
    <Button variant="bare" className="feedback-note-read" onClick={onActivate}>
      {comment.trim() || <span className="feedback-note-empty">Add a comment</span>}
    </Button>
  );
}

export type AnnotationEditorMode = "preview" | "hide" | "crop";

export function AnnotationEditorFrame({
  mode,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  children
}: PointerHandlersOf<HTMLDivElement> & {
  readonly mode: AnnotationEditorMode;
  readonly children: ReactNode;
}): React.JSX.Element {
  return (
    <div
      className="feedback-frame feedback-editor"
      data-mode={mode}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
    >
      {children}
    </div>
  );
}

export function AnnotationSelection({
  box
}: {
  readonly box: Extract<AnnotationBox, { width: number }>;
}): React.JSX.Element {
  return <div className="feedback-editor-selection" style={annotationPlacement(box)} />;
}
