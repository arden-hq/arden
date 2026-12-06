import { isWindowPresented, subscribeWindowPresentation } from "@/lib/dom/windowPresentation";
import { timerSlot } from "@/lib/dom/schedule";
import { useCallback, useRef, useState, useSyncExternalStore } from "react";
import { useLatest } from "@/lib/react/useLatest";
import { browserBridge } from "@/lib/desktop/bridge";
import { useTimeout } from "@/lib/react/useTimeout";
import { useSubscription } from "@/lib/react/useSubscription";
import { useAfterLayout } from "@/lib/react/observeLayout";
import { PREVIEW_CARD } from "@/lib/shell/previewCard";

const CURSOR_LINGER_MS = 2_000;
const DECODE_TIMEOUT_MS = 2_000;

export interface PreviewFrameSize {
  readonly pageWidth: number;
  readonly pageHeight: number;
}

export interface PreviewPointer {
  readonly tabRef: string;
  readonly x: number;
  readonly y: number;
}

export type PreviewImage =
  | (CanvasImageSource & {
      readonly naturalWidth: number;
      readonly naturalHeight: number;
    })
  | ImageBitmap;

export type DecodePreviewImage = (base64Jpeg: string) => Promise<PreviewImage>;

interface DecodedPreviewFrame {
  readonly tabRef: string;
  readonly image: PreviewImage;
  readonly pageWidth: number;
  readonly pageHeight: number;
}

interface DisplayedPreviewMeta {
  readonly tab: BrowserTab;
  readonly pageWidth: number;
  readonly pageHeight: number;
}

function previewImageSize(image: PreviewImage): { width: number; height: number } {
  if ("naturalWidth" in image) {
    return { width: image.naturalWidth, height: image.naturalHeight };
  }
  return { width: image.width, height: image.height };
}

function isClosablePreviewImage(image: PreviewImage): image is ImageBitmap {
  return "close" in image && typeof image.close === "function";
}

function closePreviewImage(image: PreviewImage): void {
  if (isClosablePreviewImage(image)) {
    image.close();
  }
}

function replaceLatestFrame(
  ref: { current: DecodedPreviewFrame | null },
  next: DecodedPreviewFrame | null
): void {
  const previous = ref.current;
  if (previous !== null && previous.image !== next?.image) {
    closePreviewImage(previous.image);
  }
  ref.current = next;
}

function base64ToBlob(base64: string, type: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return new Blob([bytes], { type });
}

async function defaultDecodeImage(base64Jpeg: string): Promise<PreviewImage> {
  if (
    typeof createImageBitmap === "function" &&
    typeof Blob === "function" &&
    typeof atob === "function"
  ) {
    return createImageBitmap(base64ToBlob(base64Jpeg, "image/jpeg"));
  }
  const image = new Image();
  image.src = `data:image/jpeg;base64,${base64Jpeg}`;
  await image.decode();
  return image;
}

export function coverPoint({
  x,
  y,
  pageWidth,
  pageHeight,
  frameWidth,
  frameHeight
}: {
  x: number;
  y: number;
  pageWidth: number;
  pageHeight: number;
  frameWidth: number;
  frameHeight: number;
}): { x: number; y: number } {
  if (pageWidth <= 0 || pageHeight <= 0 || frameWidth <= 0 || frameHeight <= 0) {
    return { x: 0, y: 0 };
  }
  const scale = Math.max(frameWidth / pageWidth, frameHeight / pageHeight);
  const offsetX = (frameWidth - pageWidth * scale) / 2;
  return { x: x * scale + offsetX, y: y * scale };
}

export function drawCoverFrame({
  canvas,
  image,
  frameWidth,
  frameHeight,
  dpr = typeof window === "undefined" ? 1 : Math.max(1, window.devicePixelRatio || 1)
}: {
  canvas: HTMLCanvasElement;
  image: PreviewImage;
  frameWidth: number;
  frameHeight: number;
  dpr?: number;
}): boolean {
  const size = previewImageSize(image);
  if (frameWidth <= 0 || frameHeight <= 0 || size.width <= 0 || size.height <= 0) {
    return false;
  }
  const pixelWidth = Math.max(1, Math.round(frameWidth * dpr));
  const pixelHeight = Math.max(1, Math.round(frameHeight * dpr));
  if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
  if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
  const ctx = canvas.getContext("2d");
  if (ctx === null) return false;
  const scale = Math.max(pixelWidth / size.width, pixelHeight / size.height);
  const drawWidth = size.width * scale;
  const drawHeight = size.height * scale;
  const offsetX = (pixelWidth - drawWidth) / 2;
  ctx.clearRect(0, 0, pixelWidth, pixelHeight);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(image, offsetX, 0, drawWidth, drawHeight);
  return true;
}

function clearCanvas(canvas: HTMLCanvasElement | null): void {
  if (canvas === null) return;
  const ctx = canvas.getContext("2d");
  ctx?.clearRect(0, 0, canvas.width, canvas.height);
}

export function useBrowserPreview({
  tab,
  tabs,
  enabled,
  frameWidth = PREVIEW_CARD.width,
  frameHeight = PREVIEW_CARD.height,
  decodeImage = defaultDecodeImage,
  decodeTimeoutMs = DECODE_TIMEOUT_MS
}: {
  tab: BrowserTab | undefined;
  tabs: readonly BrowserTab[];
  enabled: boolean;
  frameWidth?: number;
  frameHeight?: number;
  decodeImage?: DecodePreviewImage;
  decodeTimeoutMs?: number;
}): {
  canvasRef: (node: HTMLCanvasElement | null) => void;
  hasFrame: boolean;
  frameSize: PreviewFrameSize | undefined;
  pointer: PreviewPointer | undefined;
  revoked: boolean;
} {
  const presented = useSyncExternalStore(subscribeWindowPresentation, isWindowPresented);
  const tabRef = tab?.tab_ref;
  const [meta, setMeta] = useState<DisplayedPreviewMeta>();
  const [lastPointer, setLastPointer] = useState<PreviewPointer>();
  const [lingering, setLingering] = useState(false);
  const agentActive = tab?.agent_active === true;
  if (agentActive && !lingering) setLingering(true);
  useTimeout(() => setLingering(false), agentActive ? null : CURSOR_LINGER_MS);
  const currentTab = useLatest(tab);
  const frameDimensions = useLatest({ width: frameWidth, height: frameHeight });
  const decodeImageRef = useLatest(decodeImage);
  const decodeTimeoutRef = useLatest(decodeTimeoutMs);
  const canvasNodeRef = useRef<HTMLCanvasElement | null>(null);
  const latestFrameRef = useRef<DecodedPreviewFrame | null>(null);
  const paintedTabRef = useRef<string | null>(null);

  const canvasRef = useCallback(
    (node: HTMLCanvasElement | null) => {
      canvasNodeRef.current = node;
      if (node === null) {
        paintedTabRef.current = null;
        return;
      }
      const latest = latestFrameRef.current;
      if (latest === null || latest.tabRef !== currentTab.current?.tab_ref) {
        clearCanvas(node);
        paintedTabRef.current = null;
        return;
      }
      drawCoverFrame({
        canvas: node,
        image: latest.image,
        frameWidth: frameDimensions.current.width,
        frameHeight: frameDimensions.current.height
      });
      paintedTabRef.current = latest.tabRef;
      if (isClosablePreviewImage(latest.image)) {
        replaceLatestFrame(latestFrameRef, null);
      }
    },
    [currentTab, frameDimensions]
  );

  const revoked = meta !== undefined && !previewOwnerPresent(tabs, meta.tab);

  useAfterLayout(() => {
    const latest = latestFrameRef.current;
    const stale =
      !enabled ||
      revoked ||
      tabRef === undefined ||
      (latest !== null && latest.tabRef !== tabRef) ||
      (paintedTabRef.current !== null && paintedTabRef.current !== tabRef);
    if (stale) {
      replaceLatestFrame(latestFrameRef, null);
      clearCanvas(canvasNodeRef.current);
      paintedTabRef.current = null;
    } else if (latest !== null && canvasNodeRef.current !== null) {
      drawCoverFrame({
        canvas: canvasNodeRef.current,
        image: latest.image,
        frameWidth,
        frameHeight
      });
      paintedTabRef.current = latest.tabRef;
      if (isClosablePreviewImage(latest.image)) {
        replaceLatestFrame(latestFrameRef, null);
      }
    }
    if (!enabled || revoked || tabRef === undefined) {
      setMeta((prev) => (prev === undefined ? prev : undefined));
      return;
    }
    setMeta((prev) => (prev !== undefined && prev.tab.tab_ref !== tabRef ? undefined : prev));
  }, [enabled, revoked, tabRef, frameWidth, frameHeight]);

  useSubscription(() => {
    if (!enabled || !presented) return;
    return () => browserBridge().setPreviewTab(null);
  }, [enabled, presented]);

  useSubscription(() => {
    if (!enabled || !presented || tabRef === undefined) return;
    const bridge = browserBridge();
    let disposed = false;
    let decoding = false;
    let pending: { data: string; width: number; height: number } | null = null;
    const decodeTimeout = timerSlot();
    const decodeNext = () => {
      if (disposed || decoding || pending === null) return;
      const source = currentTab.current;
      if (source?.tab_ref !== tabRef) {
        pending = null;
        return;
      }
      const next = pending;
      pending = null;
      decoding = true;
      let settled = false;
      decodeTimeout.start(decodeTimeoutRef.current, () => {
        if (settled) return;
        settled = true;
        decoding = false;
        if (!disposed) decodeNext();
      });
      void decodeImageRef.current(next.data).then(
        (image) => {
          if (settled) {
            closePreviewImage(image);
            return;
          }
          settled = true;
          decodeTimeout.cancel();
          decoding = false;
          if (disposed || currentTab.current?.tab_ref !== tabRef) {
            closePreviewImage(image);
            return;
          }
          const size = previewImageSize(image);
          if (size.width > 0 && size.height > 0) {
            const canvas = canvasNodeRef.current;
            const closable = isClosablePreviewImage(image);
            if (canvas !== null) {
              drawCoverFrame({
                canvas,
                image,
                frameWidth: frameDimensions.current.width,
                frameHeight: frameDimensions.current.height
              });
              paintedTabRef.current = tabRef;
              if (closable) {
                closePreviewImage(image);
                replaceLatestFrame(latestFrameRef, null);
              } else {
                replaceLatestFrame(latestFrameRef, {
                  tabRef,
                  image,
                  pageWidth: next.width,
                  pageHeight: next.height
                });
              }
            } else {
              replaceLatestFrame(latestFrameRef, {
                tabRef,
                image,
                pageWidth: next.width,
                pageHeight: next.height
              });
            }
            setMeta((prev) => {
              if (
                prev !== undefined &&
                prev.tab.tab_ref === source.tab_ref &&
                prev.tab.session_ref === source.session_ref &&
                prev.pageWidth === next.width &&
                prev.pageHeight === next.height
              ) {
                return prev;
              }
              return { tab: source, pageWidth: next.width, pageHeight: next.height };
            });
          } else {
            closePreviewImage(image);
          }
          decodeNext();
        },
        () => {
          if (settled) return;
          settled = true;
          decodeTimeout.cancel();
          decoding = false;
          if (!disposed) decodeNext();
        }
      );
    };
    const stopFrames = bridge.onPreviewFrame((next) => {
      if (next.tab_ref !== tabRef || currentTab.current?.tab_ref !== tabRef) return;
      pending = { data: next.data, width: next.width, height: next.height };
      decodeNext();
    });
    const stopPointer = bridge.onPointer((updates) => {
      let latestUpdate: PreviewPointer | undefined;
      for (const update of updates) {
        if (update.tab_ref === tabRef) {
          latestUpdate = { tabRef, x: update.pointer.x, y: update.pointer.y };
        }
      }
      if (latestUpdate === undefined) return;
      const nextPointer = latestUpdate;
      setLastPointer((prev) =>
        prev?.tabRef === nextPointer.tabRef && prev.x === nextPointer.x && prev.y === nextPointer.y
          ? prev
          : nextPointer
      );
    });
    bridge.setPreviewTab(tabRef);
    return () => {
      disposed = true;
      pending = null;
      decodeTimeout.cancel();
      replaceLatestFrame(latestFrameRef, null);
      stopFrames();
      stopPointer();
    };
  }, [enabled, presented, tabRef]);

  const retained = enabled && !revoked && meta?.tab.tab_ref === tabRef ? meta : undefined;
  const frameSize =
    retained === undefined
      ? undefined
      : { pageWidth: retained.pageWidth, pageHeight: retained.pageHeight };
  const pointer = lastPointer?.tabRef === tabRef ? lastPointer : undefined;
  const statePointer = tab?.agent_pointer;
  const current =
    pointer ??
    (statePointer && tabRef ? { tabRef, x: statePointer.x, y: statePointer.y } : undefined);
  const pointerVisible =
    retained !== undefined && tab?.ownership !== "user" && (agentActive || lingering);
  return {
    canvasRef,
    hasFrame: retained !== undefined,
    frameSize,
    pointer: pointerVisible ? current : undefined,
    revoked
  };
}

function previewOwnerPresent(
  tabs: readonly BrowserTab[],
  owner: Pick<BrowserTab, "tab_ref" | "session_ref">
): boolean {
  return tabs.some((tab) => tab.tab_ref === owner.tab_ref && tab.session_ref === owner.session_ref);
}
