import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  coverPoint,
  drawCoverFrame,
  useBrowserPreview,
  type DecodePreviewImage,
  type PreviewImage
} from "@/hooks/useBrowserPreview";
import { usePreviewPosition, type PreviewPosition } from "@/hooks/usePreviewPosition";

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});

afterEach(() => {
  Reflect.deleteProperty(window, "ardenDesktop");
});

afterAll(async () => {
  await GlobalRegistrator.unregister();
});

function makeTab(overrides: Partial<BrowserTab> & { tab_ref: string }): BrowserTab {
  return {
    profile_ref: "default",
    title: "Example",
    url: "https://example.com",
    loading: false,
    sleeping: false,
    favicon_url: null,
    selected: false,
    ownership: "agent",
    revision: 0,
    session_ref: "s1",
    agent_active: true,
    agent_action: "Clicking",
    agent_activity_sequence: 1,
    agent_activity_at: 1000,
    agent_released_at: 0,
    agent_pointer: null,
    permission_request: null,
    ...overrides
  };
}

function makeFakeImage(naturalWidth: number, naturalHeight: number): PreviewImage {
  const image = document.createElement("img");
  Object.defineProperty(image, "naturalWidth", { value: naturalWidth, configurable: true });
  Object.defineProperty(image, "naturalHeight", { value: naturalHeight, configurable: true });
  return image;
}

interface DrawCall {
  readonly image: CanvasImageSource;
  readonly dx: number;
  readonly dy: number;
  readonly dw: number;
  readonly dh: number;
}

interface ClearCall {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

function attachRecordingContext(canvas: HTMLCanvasElement): {
  canvas: HTMLCanvasElement;
  draws: DrawCall[];
  clears: ClearCall[];
  widthWrites: number[];
  heightWrites: number[];
} {
  const draws: DrawCall[] = [];
  const clears: ClearCall[] = [];
  const widthWrites: number[] = [];
  const heightWrites: number[] = [];
  let widthValue = 0;
  let heightValue = 0;
  Object.defineProperty(canvas, "width", {
    get: () => widthValue,
    set: (value: number) => {
      widthValue = value;
      widthWrites.push(value);
    },
    configurable: true
  });
  Object.defineProperty(canvas, "height", {
    get: () => heightValue,
    set: (value: number) => {
      heightValue = value;
      heightWrites.push(value);
    },
    configurable: true
  });
  const ctx = {
    imageSmoothingEnabled: false,
    imageSmoothingQuality: "low",
    clearRect: (x: number, y: number, width: number, height: number) => {
      clears.push({ x, y, width, height });
    },
    drawImage: (image: CanvasImageSource, dx: number, dy: number, dw: number, dh: number) => {
      draws.push({ image, dx, dy, dw, dh });
    }
  };
  Reflect.set(canvas, "getContext", (kind: string) => (kind === "2d" ? ctx : null));
  return { canvas, draws, clears, widthWrites, heightWrites };
}

function makeRecordingCanvas() {
  return attachRecordingContext(document.createElement("canvas"));
}

function setViewport(width: number, height: number): void {
  Object.defineProperty(window, "innerWidth", { value: width, configurable: true });
  Object.defineProperty(window, "innerHeight", { value: height, configurable: true });
}

describe("coverPoint", () => {
  test("top-aligns vertical coordinates on tall viewports", () => {
    const mapped = coverPoint({
      x: 400,
      y: 250,
      pageWidth: 800,
      pageHeight: 1600,
      frameWidth: 320,
      frameHeight: 210
    });
    expect(mapped).toEqual({ x: 160, y: 100 });
  });

  test("horizontally centers wide viewports while keeping top edge at y=0", () => {
    const origin = coverPoint({
      x: 0,
      y: 0,
      pageWidth: 1600,
      pageHeight: 600,
      frameWidth: 320,
      frameHeight: 210
    });
    expect(origin.x).toBeCloseTo(-120, 6);
    expect(origin.y).toBe(0);

    const center = coverPoint({
      x: 800,
      y: 300,
      pageWidth: 1600,
      pageHeight: 600,
      frameWidth: 320,
      frameHeight: 210
    });
    expect(center.x).toBeCloseTo(160, 6);
    expect(center.y).toBeCloseTo(105, 6);
  });

  test("returns origin for non-positive dimensions", () => {
    expect(
      coverPoint({
        x: 50,
        y: 50,
        pageWidth: 0,
        pageHeight: 720,
        frameWidth: 320,
        frameHeight: 210
      })
    ).toEqual({ x: 0, y: 0 });
    expect(
      coverPoint({
        x: 50,
        y: 50,
        pageWidth: 1280,
        pageHeight: 720,
        frameWidth: 320,
        frameHeight: 0
      })
    ).toEqual({ x: 0, y: 0 });
  });
});

describe("drawCoverFrame", () => {
  test("draws top-aligned cover frames scaled by devicePixelRatio and reuses backing buffer", () => {
    const { canvas, draws, clears, widthWrites, heightWrites } = makeRecordingCanvas();
    const tall = makeFakeImage(300, 600);
    expect(
      drawCoverFrame({ canvas, image: tall, frameWidth: 320, frameHeight: 210, dpr: 2 })
    ).toBe(true);
    expect(canvas.width).toBe(640);
    expect(canvas.height).toBe(420);
    expect(clears).toEqual([{ x: 0, y: 0, width: 640, height: 420 }]);
    expect(draws).toHaveLength(1);
    expect(draws[0]?.dx).toBe(0);
    expect(draws[0]?.dy).toBe(0);
    expect(draws[0]?.dw).toBeCloseTo(640, 6);
    expect(draws[0]?.dh).toBeCloseTo(1280, 6);

    const wide = makeFakeImage(640, 360);
    expect(
      drawCoverFrame({ canvas, image: wide, frameWidth: 320, frameHeight: 210, dpr: 2 })
    ).toBe(true);
    expect(widthWrites).toEqual([640]);
    expect(heightWrites).toEqual([420]);
    expect(draws).toHaveLength(2);
    expect(draws[1]?.dx).toBeCloseTo((640 - (640 * 420) / 360) / 2, 6);
    expect(draws[1]?.dy).toBe(0);
    expect(draws[1]?.dh).toBeCloseTo(420, 6);
  });
});

describe("usePreviewPosition resize anchoring", () => {
  test("re-anchors bottom-right default position on window grow and shrink when position is null", async () => {
    setViewport(1000, 700);
    let latest: PreviewPosition = { x: 0, y: 0 };
    function Harness({ position }: { position: PreviewPosition | null }) {
      const { currentPosition } = usePreviewPosition({
        position,
        onPositionChange: () => {},
        width: 320,
        height: 210,
        anchor: "bottom-right"
      });
      latest = currentPosition;
      return null;
    }

    const host = document.createElement("div");
    const root: Root = createRoot(host);
    await act(async () => {
      root.render(createElement(Harness, { position: null }));
    });
    expect(latest).toEqual({ x: 668, y: 402 });

    setViewport(1400, 900);
    await act(async () => {
      window.dispatchEvent(new Event("resize"));
    });
    expect(latest).toEqual({ x: 1068, y: 602 });

    setViewport(800, 500);
    await act(async () => {
      window.dispatchEvent(new Event("resize"));
    });
    expect(latest).toEqual({ x: 468, y: 202 });

    await act(async () => {
      root.unmount();
    });
  });

  test("keeps manual position clamped to viewport on resize without snapping to default anchor", async () => {
    setViewport(1000, 700);
    let latest: PreviewPosition = { x: 0, y: 0 };
    function Harness({ position }: { position: PreviewPosition | null }) {
      const { currentPosition } = usePreviewPosition({
        position,
        onPositionChange: () => {},
        width: 320,
        height: 210,
        anchor: "bottom-right"
      });
      latest = currentPosition;
      return null;
    }

    const host = document.createElement("div");
    const root: Root = createRoot(host);
    const manual = { x: 420, y: 260 };
    await act(async () => {
      root.render(createElement(Harness, { position: manual }));
    });
    expect(latest).toEqual(manual);

    setViewport(1400, 900);
    await act(async () => {
      window.dispatchEvent(new Event("resize"));
    });
    expect(latest).toEqual(manual);

    setViewport(600, 420);
    await act(async () => {
      window.dispatchEvent(new Event("resize"));
    });
    expect(latest).toEqual({ x: 268, y: 198 });

    setViewport(1000, 700);
    await act(async () => {
      window.dispatchEvent(new Event("resize"));
    });
    expect(latest).toEqual(manual);

    await act(async () => {
      root.unmount();
    });
  });
});

describe("useBrowserPreview realtime canvas delivery", () => {
  test("paints frames directly to canvas without per-frame React re-renders, uses latest-wins decoding, and clears on tab switch or revoke", async () => {
    let frameListener:
      | ((frame: { tab_ref: string; data: string; width: number; height: number }) => void)
      | undefined;
    const previewTabs: Array<string | null> = [];
    Reflect.set(window, "ardenDesktop", {
      browser: {
        setPreviewTab: (tabRef: string | null) => {
          previewTabs.push(tabRef);
        },
        onPreviewFrame: (
          callback: (frame: { tab_ref: string; data: string; width: number; height: number }) => void
        ) => {
          frameListener = callback;
          return () => {
            if (frameListener === callback) frameListener = undefined;
          };
        },
        onPointer: () => () => {}
      }
    });

    const decodedPayloads: string[] = [];
    const deferred = new Map<string, (image: PreviewImage) => void>();
    const decodeImage: DecodePreviewImage = (data) => {
      decodedPayloads.push(data);
      return new Promise<PreviewImage>((resolve) => {
        deferred.set(data, resolve);
      });
    };

    let renders = 0;
    let latestState:
      | {
          hasFrame: boolean;
          frameSize: { pageWidth: number; pageHeight: number } | undefined;
          revoked: boolean;
        }
      | undefined;

    function Harness({
      tab,
      tabs,
      enabled
    }: {
      tab: BrowserTab | undefined;
      tabs: readonly BrowserTab[];
      enabled: boolean;
    }) {
      renders += 1;
      const preview = useBrowserPreview({
        tab,
        tabs,
        enabled,
        frameWidth: 320,
        frameHeight: 210,
        decodeImage
      });
      latestState = {
        hasFrame: preview.hasFrame,
        frameSize: preview.frameSize,
        revoked: preview.revoked
      };
      return createElement("canvas", { ref: preview.canvasRef });
    }

    const tab1 = makeTab({ tab_ref: "t1" });
    const tab2 = makeTab({ tab_ref: "t2" });
    const host = document.createElement("div");
    const root: Root = createRoot(host);

    await act(async () => {
      root.render(createElement(Harness, { tab: tab1, tabs: [tab1, tab2], enabled: true }));
    });
    const canvas = host.querySelector("canvas");
    if (canvas === null) throw new Error("expected preview canvas");
    const recording = attachRecordingContext(canvas);
    expect(previewTabs).toEqual(["t1"]);
    expect(latestState).toEqual({ hasFrame: false, frameSize: undefined, revoked: false });

    const rendersBeforeFrames = renders;
    await act(async () => {
      frameListener?.({ tab_ref: "t1", data: "f1", width: 1280, height: 720 });
      deferred.get("f1")?.(makeFakeImage(640, 360));
      await Promise.resolve();
    });
    expect(latestState).toEqual({
      hasFrame: true,
      frameSize: { pageWidth: 1280, pageHeight: 720 },
      revoked: false
    });
    expect(recording.draws).toHaveLength(1);
    const rendersAfterFirstFrame = renders;
    expect(rendersAfterFirstFrame).toBeGreaterThan(rendersBeforeFrames);

    await act(async () => {
      frameListener?.({ tab_ref: "t1", data: "f2", width: 1280, height: 720 });
      frameListener?.({ tab_ref: "t1", data: "f3", width: 1280, height: 720 });
      frameListener?.({ tab_ref: "t1", data: "f4", width: 1280, height: 720 });
      deferred.get("f2")?.(makeFakeImage(640, 360));
      await Promise.resolve();
      deferred.get("f4")?.(makeFakeImage(640, 360));
      await Promise.resolve();
    });
    expect(decodedPayloads).toEqual(["f1", "f2", "f4"]);
    expect(recording.draws).toHaveLength(3);
    expect(renders).toBe(rendersAfterFirstFrame);

    await act(async () => {
      frameListener?.({ tab_ref: "t1", data: "f5", width: 800, height: 1200 });
      deferred.get("f5")?.(makeFakeImage(320, 480));
      await Promise.resolve();
    });
    expect(latestState).toEqual({
      hasFrame: true,
      frameSize: { pageWidth: 800, pageHeight: 1200 },
      revoked: false
    });
    expect(recording.draws).toHaveLength(4);
    expect(renders).toBe(rendersAfterFirstFrame + 1);

    const clearsBeforeSwitch = recording.clears.length;
    await act(async () => {
      root.render(createElement(Harness, { tab: tab2, tabs: [tab1, tab2], enabled: true }));
    });
    expect(latestState).toEqual({ hasFrame: false, frameSize: undefined, revoked: false });
    expect(recording.clears.length).toBeGreaterThan(clearsBeforeSwitch);

    await act(async () => {
      frameListener?.({ tab_ref: "t2", data: "t2-f1", width: 1280, height: 720 });
      deferred.get("t2-f1")?.(makeFakeImage(640, 360));
      await Promise.resolve();
    });
    expect(latestState?.hasFrame).toBe(true);

    const clearsBeforeRevoke = recording.clears.length;
    await act(async () => {
      root.render(createElement(Harness, { tab: tab2, tabs: [tab1], enabled: true }));
    });
    expect(latestState?.hasFrame).toBe(false);
    expect(latestState?.frameSize).toBeUndefined();
    expect(recording.clears.length).toBeGreaterThan(clearsBeforeRevoke);

    await act(async () => {
      root.unmount();
    });
  });
});
