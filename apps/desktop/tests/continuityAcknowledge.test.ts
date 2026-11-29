import { expect, mock, test } from "bun:test";
import { ApiError } from "@/api/core";

const SEEN = {
  state_version: 3,
  arrivals_through: 0,
  question_changes_through: 10,
  last_acknowledgement_hash: null,
  acknowledged_at: "2026-10-31T11:34:30.221Z"
};
let saves = 0;
let answer: () => Promise<unknown> = async () => SEEN;

void mock.module("@/api/continuity", () => ({
  fetchSpaceContinuity: async () => ({ seen: SEEN }),
  acknowledgeSpaceContinuity: () => {
    saves += 1;
    return answer();
  }
}));
const { acknowledgeContinuity, refreshSpaceContinuity } = await import("@/stores/continuity");
const RENDERED = [{ kind: "question", question_id: "q-1", revision: 11 }] as const;

test("a refused seen save reports failure, so the lane retries instead of going quiet", async () => {
  await refreshSpaceContinuity("space-a");
  answer = () => Promise.reject(new ApiError({ status: 409, text: "visible gap" }));
  expect(await acknowledgeContinuity("space-a", RENDERED)).toBe(false);
  answer = async () => ({ ...SEEN, state_version: 4 });
  expect(await acknowledgeContinuity("space-a", RENDERED)).toBe(true);
  expect(saves).toBe(2);
});
