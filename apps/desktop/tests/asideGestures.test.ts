import { describe, expect, it } from "bun:test";
import { createAsideGestureEngine } from "../electron/aside-gestures.cjs";
import { createAsideHost } from "../electron/aside-host.cjs";

function makeHarness() {
  let clock = 1_000;
  const events: string[] = [];
  const timers: Array<{ id: number; at: number; fn: () => void; active: boolean }> = [];
  let nextId = 1;

  const engine = createAsideGestureEngine({
    setTimer: (fn, ms) => {
      const entry = { id: nextId++, at: clock + ms, fn, active: true };
      timers.push(entry);
      return entry.id;
    },
    clearTimer: (handle) => {
      const found = timers.find((t) => t.id === handle);
      if (found) found.active = false;
    },
    onTap: () => events.push("tap"),
    onHoldStart: () => events.push("hold-start"),
    onHoldEnd: () => events.push("hold-end")
  });

  const advance = (ms: number) => {
    clock += ms;
    for (const t of timers) {
      if (t.active && t.at <= clock) {
        t.active = false;
        t.fn();
      }
    }
  };

  return { engine, events, advance };
}

describe("Aside ⌥⌘ gesture engine", () => {
  it("fires tap immediately on release with zero delay", () => {
    const h = makeHarness();
    h.engine.handle("down");
    h.advance(100);
    h.engine.handle("up");
    expect(h.events).toEqual(["tap"]);
  });

  it("fires hold-start after 260 ms and hold-end on release", () => {
    const h = makeHarness();
    h.engine.handle("down");
    h.advance(260);
    expect(h.events).toEqual(["hold-start"]);
    h.advance(500);
    h.engine.handle("up");
    expect(h.events).toEqual(["hold-start", "hold-end"]);
  });

  it("cancels cleanly when another key is pressed (e.g. ⌥⌘I or ⌥⌘L)", () => {
    const h = makeHarness();
    h.engine.handle("down");
    h.advance(60);
    h.engine.handle("cancel");
    h.advance(50);
    h.engine.handle("up");
    expect(h.events).toEqual([]);
  });
});

describe("Aside Electron host HTTP serialization", () => {
  it("serializes JSON string bodies for localService.request and surfaces server errors", async () => {
    const calls: Array<{ path: string; method?: string; body?: unknown }> = [];
    const windowCalls: string[] = [];
    const handlers = new Map<string, (...args: never[]) => unknown>();

    const host = createAsideHost({
      app: { isPackaged: false },
      systemPreferences: {
        getMediaAccessStatus: () => "granted",
        askForMediaAccess: async () => true
      },
      localService: {
        request: async (req) => {
          calls.push(req);
          if (req.path === "/aside/reset") {
            return { ok: true, status: 200, data: { ok: true } };
          }
          if (req.path === "/aside/handoff") {
            return {
              ok: true,
              status: 200,
              data: {
                answer: "Continuing in Main.",
                session: { kind: "session", session_id: "main-1" },
                used: [],
                jobs: [],
                latency_ms: 12,
                handed_off: true
              }
            };
          }
          return {
            ok: false,
            status: 400,
            data: { detail: "Add an OpenAI API key in Settings to use Aside." }
          };
        }
      },
      asideWindow: {
        present: () => {},
        setContentProtection: (enabled) => {
          windowCalls.push(`contentProtection:${enabled}`);
        },
        hide: () => {
          windowCalls.push("hide");
        },
        openChat: (sessionId) => {
          windowCalls.push(`open:${sessionId}`);
        }
      }
    });

    const invoke = (channel: string, ...args: unknown[]) => {
      const fn = handlers.get(channel);
      if (fn === undefined) throw new Error(`Missing handler ${channel}`);
      return Reflect.apply(fn, undefined, [{ sender: {} }, ...args]);
    };

    host.registerIpc(
      {
        handle: (channel, fn) => {
          handlers.set(channel, fn);
        },
        on: () => {},
        removeHandler: () => {},
        removeListener: () => {}
      },
      { app: () => {}, "main-window": () => {} }
    );

    const asked = await invoke("aside:ask", {
      prompt: "What is on screen?",
      image: { media_type: "image/jpeg", data: "AAAA" },
      app_name: "Chrome",
      window_title: "Inbox"
    });
    expect(asked).toEqual({
      ok: false,
      data: { detail: "Add an OpenAI API key in Settings to use Aside." },
      error: "Add an OpenAI API key in Settings to use Aside."
    });
    expect(typeof calls[0]?.body).toBe("string");
    expect(calls[0]?.body).toBe(
      JSON.stringify({
        prompt: "What is on screen?",
        image: { kind: "image", media_type: "image/jpeg", data: "AAAA" },
        app_name: "Chrome",
        window_title: "Inbox",
        handoff: false
      })
    );

    const handed = await invoke("aside:handoff", "Send summary");
    expect(handed).toMatchObject({ ok: true });
    expect(calls[1]?.body).toBe(JSON.stringify({ prompt: "Send summary" }));
    expect(windowCalls).toEqual(["hide", "open:main-1"]);

    const resetOk = await invoke("aside:reset");
    expect(resetOk).toBe(true);

    expect(await invoke("aside:set-content-protection", false)).toBe(true);
    expect(await invoke("aside:set-content-protection", true)).toBe(true);
    expect(await invoke("aside:set-content-protection", "no")).toBe(false);
    expect(windowCalls).toEqual([
      "hide",
      "open:main-1",
      "contentProtection:false",
      "contentProtection:true"
    ]);

    host.dispose();
  });
});
