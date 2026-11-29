import { describe, expect, test } from "bun:test";
import { isMomentumTail } from "@/features/chat/lib/trackpadMomentum";

const firstLift = (deltas: number[]) =>
  deltas.findIndex((_, index) => isMomentumTail(deltas.slice(0, index + 1)));

describe("isMomentumTail", () => {
  test("a 120 Hz trackpad's whole-pixel momentum reads as lifted", () => {
    const flick = [12, 13, 26, 15, 10, 16, 14, 32, 30, 29, 28, 27, 26, 25, 24, 23, 23, 22, 21, 21];
    expect(firstLift(flick)).toBeGreaterThan(7);
  });

  test("jumpy finger movement never reads as lifted", () => {
    expect(firstLift([3, 2, 4, 2, 5, 10, 7, 7, 3, 7, 7, 13, 2, 12, 4, 15, 6, 7, 7, 7])).toBe(-1);
  });

  test("steady finger movement never reads as lifted", () => {
    expect(firstLift(Array.from({ length: 20 }, () => 2))).toBe(-1);
  });
});
