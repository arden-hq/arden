import { expect, test } from "bun:test";
import type { SpaceOpening } from "@/actions/spaces/detail";
import {
  forgetLandingFailure,
  landWhereNothingIsOpen,
  retryLanding,
  useLanding,
  type LandingSteps
} from "@/actions/landing";
import { replacesHistoryEntry } from "@/lib/navigation/appHistory";

function steps(input: {
  readonly reload?: string;
  readonly chatOpens?: boolean;
  readonly nothingOpen?: boolean;
  readonly main?: SpaceOpening;
}) {
  const calls = { chats: 0, mains: 0 };
  const built: LandingSteps = {
    reloadPlace: () => input.reload,
    openChat: () => {
      calls.chats += 1;
      return Promise.resolve(input.chatOpens === true ? "opened" : "failed");
    },
    nothingOpen: () => input.nothingOpen ?? true,
    openMain: () => {
      calls.mains += 1;
      return Promise.resolve(input.main ?? "opened");
    }
  };
  return { calls, built };
}

test("a chat restored after a reload is where the app lands; Main is not opened over it", async () => {
  forgetLandingFailure();
  const { calls, built } = steps({ reload: "chat-1", chatOpens: true });
  await landWhereNothingIsOpen(built);
  expect(calls).toEqual({ chats: 1, mains: 0 });
});

test("a draft the person opened while the reload chat resolved is kept", async () => {
  forgetLandingFailure();
  const { calls, built } = steps({ reload: "gone", chatOpens: false, nothingOpen: false });
  await landWhereNothingIsOpen(built);
  expect(calls).toEqual({ chats: 1, mains: 0 });
  expect(useLanding.getState().failed).toBe(false);
});

test("a failed landing waits for Retry instead of trying again by itself", async () => {
  forgetLandingFailure();
  const failing = steps({ main: "failed" });
  await landWhereNothingIsOpen(failing.built);
  expect(useLanding.getState().failed).toBe(true);
  await landWhereNothingIsOpen(failing.built);
  expect(failing.calls.mains).toBe(1);
  const working = steps({});
  await retryLanding(working.built);
  expect(working.calls.mains).toBe(1);
  expect(useLanding.getState().failed).toBe(false);
});

test("the empty start is not kept in Back history once something opens", () => {
  const spaceOf = () => "main";
  expect(
    replacesHistoryEntry({ kind: "home" }, { kind: "session", session_id: "main-chat" }, spaceOf)
  ).toBe(true);
  expect(
    replacesHistoryEntry(
      { kind: "home", newChatSpaceId: null },
      { kind: "session", session_id: "s" },
      spaceOf
    )
  ).toBe(false);
});
