import { expect, test } from "bun:test";
import { chatRowHeights } from "@/features/chat/lib/chatRowHeights";

const keys = ["a", "b", "c"];

test("a revisit keeps the heights measured in earlier visits that were not measured again", () => {
  chatRowHeights.keep("revisit", {
    geometry: "600",
    heights: new Map([["a", 10], ["b", 20]]),
    liveKeys: keys
  });
  chatRowHeights.keep("revisit", {
    geometry: "600",
    heights: new Map([["b", 25], ["c", 30]]),
    liveKeys: keys
  });
  expect([...(chatRowHeights.restore("revisit")?.heights ?? [])]).toEqual([
    ["a", 10],
    ["b", 25],
    ["c", 30]
  ]);
});

test("a revisit at another width keeps only what it measured", () => {
  chatRowHeights.keep("resized", { geometry: "600", heights: new Map([["a", 10]]), liveKeys: keys });
  chatRowHeights.keep("resized", { geometry: "480", heights: new Map([["b", 20]]), liveKeys: keys });
  expect([...(chatRowHeights.restore("resized")?.heights ?? [])]).toEqual([["b", 20]]);
});
