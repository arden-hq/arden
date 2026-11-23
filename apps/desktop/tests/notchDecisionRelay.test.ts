import { EventEmitter } from "node:events";
import { expect, test } from "bun:test";

const { ipcContract: ipc, defineHandlers } = await import("../electron/ipc-contract.cjs");
const { notchDecisionHandlers } = await import("../electron/notch-decisions.cjs");

class Page extends EventEmitter {
  readonly heard: unknown[] = [];
  send(channel: string, value: unknown): void {
    if (channel === ipc.notch.onDecision.channel) this.heard.push(value);
  }
}

function app() {
  const handlers = new Map<string, (event: { sender: Page }, ...args: unknown[]) => unknown>();
  const ipcMain = {
    handle: (channel: string, handler: (event: { sender: Page }, ...args: unknown[]) => unknown) =>
      handlers.set(channel, handler),
    on: (channel: string, handler: (event: { sender: Page }, ...args: unknown[]) => unknown) =>
      handlers.set(channel, handler),
    removeHandler: () => {},
    removeListener: () => {}
  };
  const notch = new Page();
  let main: { webContents: Page; isDestroyed: () => boolean } | null = null;
  defineHandlers(
    ipcMain,
    { decide: ipc.notch.decide, listening: ipc.notch.listening },
    notchDecisionHandlers({ notchContents: () => notch, getMainWindow: () => main }),
    {
      app: () => {},
      "main-window": (event: { sender: Page }) => {
        if (event.sender !== main?.webContents) throw new Error("Untrusted sender");
      }
    }
  );
  const call = (channel: string, sender: Page, ...args: unknown[]) =>
    handlers.get(channel)?.({ sender }, ...args);
  return {
    notch,
    open(page: Page) {
      main = { webContents: page, isDestroyed: () => false };
    },
    close() {
      main = null;
    },
    decide: (decision: unknown, sender: Page = notch) => call(ipc.notch.decide.channel, sender, decision),
    listening: (page: Page) => call(ipc.notch.listening.channel, page)
  };
}

const start = { phase: "start", attempt: "a-1" };
const answered = { phase: "answered", attempt: "a-1" };

test("an answer the notch makes before the main page listens reaches it in order once it does", () => {
  const relay = app();
  const page = new Page();
  relay.decide(start);
  relay.open(page);
  relay.decide(answered);
  expect(page.heard).toEqual([]);
  relay.listening(page);
  expect(page.heard).toEqual([start, answered]);
  relay.decide({ phase: "start", attempt: "a-2" });
  expect(page.heard).toEqual([start, answered, { phase: "start", attempt: "a-2" }]);
});

test("a page that reloads hears nothing until it listens again; its frames and in-page moves do not count", () => {
  const relay = app();
  const page = new Page();
  relay.open(page);
  relay.listening(page);
  relay.decide(start);
  page.emit("did-start-navigation", { isMainFrame: false, isSameDocument: false });
  page.emit("did-start-navigation", { isMainFrame: true, isSameDocument: true });
  relay.decide({ phase: "failed", attempt: "a-0" });
  expect(page.heard).toEqual([start, { phase: "failed", attempt: "a-0" }]);
  page.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
  relay.decide(answered);
  expect(page.heard).toEqual([start, { phase: "failed", attempt: "a-0" }]);
  relay.listening(page);
  expect(page.heard).toEqual([start, { phase: "failed", attempt: "a-0" }, start, answered]);
  page.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
  relay.listening(page);
  expect(page.heard.length).toBe(4);
});

test("a closed main window, or a new one that has not listened, holds the answers", () => {
  const relay = app();
  const first = new Page();
  relay.open(first);
  relay.listening(first);
  relay.close();
  relay.decide(start);
  const second = new Page();
  relay.open(second);
  relay.decide(answered);
  expect(first.heard).toEqual([]);
  expect(second.heard).toEqual([]);
  relay.listening(second);
  expect(second.heard).toEqual([start, answered]);
});

test("only the notch can answer, and only the main page can listen", () => {
  const relay = app();
  const page = new Page();
  const stranger = new Page();
  relay.open(page);
  expect(ipc.notch.listening.trust).toBe("main-window");
  relay.listening(stranger);
  relay.decide(start, stranger);
  relay.listening(page);
  expect(page.heard).toEqual([]);
  expect(stranger.heard).toEqual([]);
});
