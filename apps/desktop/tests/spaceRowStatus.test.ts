import { expect, test } from "bun:test";
import { SPACE_MARK_STATE } from "@/components/domain/space-mark/causticRenderer";
import { spaceRowStatus } from "@/features/sessions/lib/spaceRowStatus";
import type { SpaceItem } from "@/features/sessions/lib/useSpaces";

type SpaceRowInput = Pick<SpaceItem, "ask" | "state" | "active" | "unread">;

function input(overrides: Partial<SpaceRowInput> = {}): SpaceRowInput {
  return {
    ask: undefined,
    state: SPACE_MARK_STATE.idle,
    active: false,
    unread: false,
    ...overrides
  };
}

test("spaceRowStatus handles blocked, asking, active+unread, unread and calm without adding a working dot", () => {
  expect(
    spaceRowStatus(input({ state: SPACE_MARK_STATE.blocked, unread: true, ask: "Approve?" }))
  ).toEqual({
    dot: "blocked",
    hollow: false,
    detailTone: "need",
    attention: "blocked",
    unreadHighlight: false
  });

  expect(spaceRowStatus(input({ state: SPACE_MARK_STATE.working, unread: false }))).toEqual({
    dot: undefined,
    hollow: false,
    detailTone: "live",
    attention: undefined,
    unreadHighlight: false
  });

  expect(spaceRowStatus(input({ state: SPACE_MARK_STATE.working, unread: true }))).toEqual({
    dot: "unread",
    hollow: false,
    detailTone: "live",
    attention: undefined,
    unreadHighlight: true
  });

  expect(
    spaceRowStatus(input({ state: SPACE_MARK_STATE.asking, ask: "Which day?", unread: true }))
  ).toEqual({
    dot: "ask",
    hollow: false,
    detailTone: "need",
    attention: "ask",
    unreadHighlight: true
  });

  expect(spaceRowStatus(input({ active: true, unread: true }))).toEqual({
    dot: "unread",
    hollow: true,
    detailTone: undefined,
    attention: undefined,
    unreadHighlight: false
  });

  expect(spaceRowStatus(input({ active: false, unread: true }))).toEqual({
    dot: "unread",
    hollow: false,
    detailTone: "unread",
    attention: undefined,
    unreadHighlight: true
  });

  expect(spaceRowStatus(input({ active: false, unread: false }))).toEqual({
    dot: undefined,
    hollow: false,
    detailTone: "quiet",
    attention: undefined,
    unreadHighlight: false
  });

  expect(spaceRowStatus(input({ active: true, unread: false }))).toEqual({
    dot: undefined,
    hollow: false,
    detailTone: undefined,
    attention: undefined,
    unreadHighlight: false
  });
});
