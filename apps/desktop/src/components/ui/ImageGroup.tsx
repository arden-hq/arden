import { use, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { ImageViewer } from "@/components/ui/ImageViewer";
import {
  ImageGroupContext,
  type GroupImage,
  type ImageGroupHandle
} from "@/components/ui/imageGroupMember";

export function ImageGroup({ children }: { readonly children: ReactNode }): React.ReactNode {
  if (use(ImageGroupContext) !== null) return children;
  return <OwnImageGroup>{children}</OwnImageGroup>;
}

function OwnImageGroup({ children }: { readonly children: ReactNode }) {
  const members = useRef(new Map<HTMLElement, GroupImage>());
  const [view, setView] = useState<{
    readonly images: readonly GroupImage[];
    readonly index: number;
  }>({
    images: [],
    index: 0
  });
  const [open, setOpen] = useState(false);
  const group = useMemo<ImageGroupHandle>(
    () => ({
      register: (node, image) => {
        members.current.set(node, image);
        return () => members.current.delete(node);
      },
      open: (node) => {
        const ordered = [...members.current].toSorted(([a], [b]) =>
          a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1
        );
        const index = ordered.findIndex(([member]) => member === node);
        if (index < 0) return;
        setView({ images: ordered.map(([, image]) => image), index });
        setOpen(true);
      }
    }),
    []
  );
  const shown = view.images[view.index];
  const count = view.images.length;
  const step = useMemo(
    () =>
      count > 1
        ? {
            index: view.index,
            count,
            go: (index: number) => setView((current) => ({ ...current, index }))
          }
        : undefined,
    [count, view.index]
  );
  return (
    <ImageGroupContext value={group}>
      {children}
      <ImageViewer
        open={open}
        onClose={() => setOpen(false)}
        src={shown?.src ?? ""}
        alt={shown?.alt ?? ""}
        step={step}
      />
    </ImageGroupContext>
  );
}
