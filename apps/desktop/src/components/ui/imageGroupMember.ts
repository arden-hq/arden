import { createContext, use, useCallback, useState } from "react";
import { useAfterLayout } from "@/lib/react/observeLayout";

export interface GroupImage {
  readonly src: string;
  readonly alt: string;
}

export interface ImageGroupHandle {
  readonly register: (node: HTMLElement, image: GroupImage) => () => void;
  readonly open: (node: HTMLElement) => void;
}

export const ImageGroupContext = createContext<ImageGroupHandle | null>(null);

export function useImageGroupMember(image: GroupImage): {
  readonly ref: (node: HTMLElement | null) => void;
  readonly open: () => void;
} {
  const group = use(ImageGroupContext);
  const [node, setNode] = useState<HTMLElement | null>(null);
  const { src, alt } = image;
  useAfterLayout(() => {
    if (group === null || node === null) return;
    return group.register(node, { src, alt });
  }, [group, node, src, alt]);
  const open = useCallback(() => {
    if (group !== null && node !== null) group.open(node);
  }, [group, node]);
  return { ref: setNode, open };
}
