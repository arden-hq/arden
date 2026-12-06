import { describe, expect, test } from "bun:test";
import { createClipboardGuard } from "../electron/browser-clipboard-guard.cjs";
import { isBlockedBrowserRequest, normalizeBrowserUrl } from "../electron/browser-url-policy.cjs";

function makeFakeClipboard(initial: { text?: string; html?: string; rtf?: string; png?: Buffer | null } = {}) {
  let state = {
    text: initial.text ?? "",
    html: initial.html ?? "",
    rtf: initial.rtf ?? "",
    png: initial.png ?? null
  };
  let writes = 0;
  let clears = 0;
  return {
    get state() {
      return state;
    },
    get writes() {
      return writes;
    },
    get clears() {
      return clears;
    },
    readText: () => state.text,
    readHTML: () => state.html,
    readRTF: () => state.rtf,
    readImage: () => ({
      isEmpty: () => state.png === null,
      toPNG: () => state.png ?? Buffer.alloc(0)
    }),
    write: (data: {
      text?: string;
      html?: string;
      rtf?: string;
      image?: { isEmpty: () => boolean; toPNG: () => Buffer };
    }) => {
      writes += 1;
      state = {
        text: data.text ?? "",
        html: data.html ?? "",
        rtf: data.rtf ?? "",
        png: data.image && !data.image.isEmpty() ? data.image.toPNG() : null
      };
    },
    clear: () => {
      clears += 1;
      state = { text: "", html: "", rtf: "", png: null };
    }
  };
}

describe("browser clipboard guard", () => {
  test("restores user clipboard when a browser action overwrites it", async () => {
    const clipboard = makeFakeClipboard({ text: "user-secret", html: "<b>user</b>" });
    const guard = createClipboardGuard(clipboard);
    await guard.guard(async () => {
      clipboard.write({ text: "copied-by-page" });
    });
    expect(clipboard.state).toEqual({
      text: "user-secret",
      html: "<b>user</b>",
      rtf: "",
      png: null
    });
  });

  test("does not rewrite clipboard when untouched and ref-counts nested actions", async () => {
    const clipboard = makeFakeClipboard({ text: "steady" });
    const guard = createClipboardGuard(clipboard);
    await guard.guard(async () => {});
    expect(clipboard.writes).toBe(0);

    await guard.guard(async () => {
      clipboard.write({ text: "dirty-outer" });
      await guard.guard(async () => {
        clipboard.write({ text: "dirty-inner" });
      });
      expect(clipboard.state.text).toBe("dirty-inner");
    });
    expect(clipboard.state.text).toBe("steady");
  });

  test("clears clipboard on restore when it started empty", async () => {
    const clipboard = makeFakeClipboard();
    const guard = createClipboardGuard(clipboard);
    await guard.guard(async () => {
      clipboard.write({ text: "leaked" });
    });
    expect(clipboard.clears).toBe(1);
    expect(clipboard.state.text).toBe("");
  });

  test("skips readImage when availableFormats has no image and compares images via toBitmap instead of toPNG", async () => {
    let readImageCalls = 0;
    let pngCalls = 0;
    let bitmapCalls = 0;
    let formats: string[] = ["text/plain"];
    let currentText = "hello";
    let currentBitmap: Buffer | null = null;
    let currentSize = { width: 0, height: 0 };
    let restoredImage: unknown = null;

    const makeImage = (bitmap: Buffer | null, size: { width: number; height: number }) => ({
      isEmpty: () => bitmap === null,
      getSize: () => size,
      toBitmap: () => {
        bitmapCalls += 1;
        return bitmap ?? Buffer.alloc(0);
      },
      toPNG: () => {
        pngCalls += 1;
        return Buffer.from("png");
      }
    });

    const clipboard = {
      availableFormats: () => formats,
      readText: () => currentText,
      readHTML: () => "",
      readRTF: () => "",
      readImage: () => {
        readImageCalls += 1;
        return makeImage(currentBitmap, currentSize);
      },
      write: (data: { text?: string; image?: unknown }) => {
        currentText = data.text ?? "";
        restoredImage = data.image ?? null;
      },
      clear: () => {
        currentText = "";
        currentBitmap = null;
      }
    };

    const guard = createClipboardGuard(clipboard);
    await guard.guard(async () => {});
    expect(readImageCalls).toBe(0);
    expect(pngCalls).toBe(0);

    formats = ["image/png"];
    currentBitmap = Buffer.from([1, 2, 3, 4]);
    currentSize = { width: 2, height: 2 };
    await guard.guard(async () => {
      currentBitmap = Buffer.from([9, 9, 9, 9]);
    });
    expect(readImageCalls).toBe(2);
    expect(bitmapCalls).toBe(2);
    expect(pngCalls).toBe(0);
    expect(restoredImage).not.toBeNull();
  });
});

describe("browser loopback and SSRF guard", () => {
  test("blocks reserved Arden loopback ports and cloud metadata hosts", () => {
    const blocked = new Set([8476, 5173]);
    expect(
      isBlockedBrowserRequest({ url: "http://127.0.0.1:8476/sessions", blockedLoopbackPorts: blocked })
    ).toBe(true);
    expect(
      isBlockedBrowserRequest({ url: "http://localhost:8476/health", blockedLoopbackPorts: blocked })
    ).toBe(true);
    expect(
      isBlockedBrowserRequest({ url: "ws://[::1]:5173/hmr", blockedLoopbackPorts: blocked })
    ).toBe(true);
    expect(
      isBlockedBrowserRequest({ url: "http://169.254.169.254/latest/meta-data/" })
    ).toBe(true);
    expect(() => normalizeBrowserUrl("http://127.0.0.1:8476/sessions", null, blocked)).toThrow();
    expect(normalizeBrowserUrl("http://localhost:3000/app", null, blocked)).toBe(
      "http://localhost:3000/app"
    );
  });

  test("blocks public-origin subrequests targeting loopback or link-local hosts", () => {
    expect(
      isBlockedBrowserRequest({
        url: "http://127.0.0.1:3000/internal",
        initiatorUrl: "https://untrusted.example/page"
      })
    ).toBe(true);
    expect(
      isBlockedBrowserRequest({
        url: "http://localhost:3000/api",
        initiatorUrl: "http://localhost:3000/"
      })
    ).toBe(false);
    expect(
      isBlockedBrowserRequest({
        url: "https://api.example.com/data",
        initiatorUrl: "https://untrusted.example/page"
      })
    ).toBe(false);
  });
});
