import { describe, expect, test } from "bun:test";
import { deliverHostSignal } from "../electron/daemon-messages.cjs";

describe("computer cursor host signal", () => {
  test("delivers valid move and hide signals and rejects malformed payloads", () => {
    const received: unknown[] = [];
    const handlers = {
      onKeepAwake: () => {},
      onLoginPath: () => {},
      onComputerCursor: (signal: unknown) => received.push(signal)
    };

    expect(
      deliverHostSignal(
        {
          type: "computer_cursor",
          event: { kind: "move", x: 640, y: 360, label: "Clicking control", click: true }
        },
        handlers
      )
    ).toBe(true);

    expect(
      deliverHostSignal({ type: "computer_cursor", event: { kind: "hide" } }, handlers)
    ).toBe(true);

    expect(
      deliverHostSignal(
        { type: "computer_cursor", event: { kind: "move", x: Number.NaN, y: 10, label: "", click: false } },
        handlers
      )
    ).toBe(false);

    expect(received).toEqual([
      { kind: "move", x: 640, y: 360, label: "Clicking control", click: true },
      { kind: "hide" }
    ]);
  });
});
