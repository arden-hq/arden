import { useRef, useState, type ReactNode } from "react";
import { Dialog } from "@/components/ui/Dialog";
import { Button } from "@/components/ui/Button";
import { ChevronLeft, ChevronRight, X } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";
import { useEventListener } from "@/lib/react/useEventListener";
import { useFocusWhen } from "@/lib/react/useFocusWhen";
import { KEY } from "@/lib/dom/keys";

interface ImageViewerAction {
  readonly id: string;
  readonly label: string;
  readonly icon: ReactNode;
  readonly run: () => void;
}

interface ImageViewerStep {
  readonly index: number;
  readonly count: number;
  readonly go: (index: number) => void;
}

export function ImageViewer({
  open,
  onClose,
  src,
  alt,
  actions = [],
  step
}: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly src: string;
  readonly alt: string;
  readonly actions?: readonly ImageViewerAction[] | undefined;
  readonly step?: ImageViewerStep | undefined;
}): React.JSX.Element {
  const [held, setHeld] = useState({ src, alt });
  if (open && (held.src !== src || held.alt !== alt)) setHeld({ src, alt });
  const previous = step !== undefined && step.index > 0 ? step.index - 1 : undefined;
  const next = step !== undefined && step.index < step.count - 1 ? step.index + 1 : undefined;
  const closeButton = useRef<HTMLButtonElement>(null);
  const stepIndex = step?.index;
  useFocusWhen(
    open && stepIndex !== undefined,
    () => {
      const focused = document.activeElement;
      if (focused === null || focused === document.body || (focused as HTMLButtonElement).disabled)
        closeButton.current?.focus();
    },
    { restartOn: [stepIndex] }
  );
  useEventListener(
    window,
    "keydown",
    (event) => {
      if (step === undefined || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey)
        return;
      let target: number | undefined;
      if (event.key === KEY.arrowLeft) target = previous;
      else if (event.key === KEY.arrowRight) target = next;
      if (target === undefined) return;
      event.preventDefault();
      step.go(target);
    },
    { enabled: open && step !== undefined }
  );
  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="fit"
      scroll={false}
      scrimTone="media"
      ariaLabel={held.alt || "Image"}
    >
      <div className="absolute left-[calc(100%+0.5rem)] top-0 flex flex-col gap-2">
        <Button
          iconOnly
          ref={closeButton}
          iconTone="secondary"
          size="lg"
          shape="circle"
          onClick={onClose}
          aria-label="Close image"
          title="Close"
        >
          <X size={ICON.SM} />
        </Button>
        {actions.map((action) => (
          <Button
            iconOnly
            key={action.id}
            iconTone="secondary"
            size="lg"
            shape="circle"
            onClick={action.run}
            aria-label={action.label}
            title={action.label}
          >
            {action.icon}
          </Button>
        ))}
      </div>
      {step === undefined ? null : (
        <>
          <div className="absolute right-[calc(100%+0.5rem)] top-1/2 -translate-y-1/2">
            <Button
              iconOnly
              iconTone="secondary"
              size="lg"
              shape="circle"
              disabled={previous === undefined}
              onClick={() => previous !== undefined && step.go(previous)}
              aria-label="Previous image"
              title="Previous"
            >
              <ChevronLeft size={ICON.SM} />
            </Button>
          </div>
          <div className="absolute left-[calc(100%+0.5rem)] top-1/2 -translate-y-1/2">
            <Button
              iconOnly
              iconTone="secondary"
              size="lg"
              shape="circle"
              disabled={next === undefined}
              onClick={() => next !== undefined && step.go(next)}
              aria-label="Next image"
              title="Next"
            >
              <ChevronRight size={ICON.SM} />
            </Button>
          </div>
        </>
      )}
      <img
        src={held.src}
        alt={held.alt}
        decoding="async"
        referrerPolicy="no-referrer"
        className="block h-auto max-h-[calc(100vh-6rem)] max-w-[calc(100vw-8rem)] object-contain"
      />
    </Dialog>
  );
}
