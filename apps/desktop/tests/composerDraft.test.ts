import { expect, test } from "bun:test";
import { getState } from "@/stores";
import { COMPOSER_DRAFT_MODE, draftFor, EMPTY_COMPOSER_DRAFT } from "@/stores/composer-draft";

test("an older rejection cannot restore text after a newer submission empties the composer", () => {
  const key = "composer-draft-replaced";
  const { patchComposerDraft, consumeComposerDraft } = getState();
  patchComposerDraft(key, { text: "Earlier reply" });
  const earlier = consumeComposerDraft(key, { text: "" });
  patchComposerDraft(key, { text: "Edited message", mode: COMPOSER_DRAFT_MODE.queueEdit });
  const later = consumeComposerDraft(key, { text: "", mode: COMPOSER_DRAFT_MODE.message });
  try {
    expect(earlier(true)).toBe(false);
    expect(draftFor(getState(), key)).toEqual(EMPTY_COMPOSER_DRAFT);
    expect(later(true)).toBe(true);
    expect(draftFor(getState(), key)).toMatchObject({
      mode: COMPOSER_DRAFT_MODE.queueEdit,
      text: "Edited message"
    });
  } finally {
    patchComposerDraft(key, EMPTY_COMPOSER_DRAFT);
  }
});

test("clearing queued text to type a replacement keeps the edit intent", () => {
  const key = "composer-draft-queue-replacement";
  const { patchComposerDraft } = getState();
  try {
    patchComposerDraft(key, { mode: COMPOSER_DRAFT_MODE.queueEdit, text: "Original message" });
    patchComposerDraft(key, { text: "" });
    expect(draftFor(getState(), key).mode).toBe(COMPOSER_DRAFT_MODE.queueEdit);
    patchComposerDraft(key, { text: "Replacement message" });
    expect(draftFor(getState(), key)).toMatchObject({
      mode: COMPOSER_DRAFT_MODE.queueEdit,
      text: "Replacement message"
    });
  } finally {
    patchComposerDraft(key, EMPTY_COMPOSER_DRAFT);
  }
});

test("saving a draft in another chat leaves the submitted draft recoverable", () => {
  const key = "composer-draft-original-chat";
  const other = "composer-draft-other-chat";
  const { patchComposerDraft, consumeComposerDraft } = getState();
  patchComposerDraft(key, { text: "Recover this reply" });
  const settle = consumeComposerDraft(key, { text: "" });
  patchComposerDraft(other, { text: "Keep this draft too" });
  try {
    expect(settle(true)).toBe(true);
    expect(draftFor(getState(), key).text).toBe("Recover this reply");
    expect(draftFor(getState(), other).text).toBe("Keep this draft too");
    expect(settle(true)).toBe(false);
  } finally {
    patchComposerDraft(key, EMPTY_COMPOSER_DRAFT);
    patchComposerDraft(other, EMPTY_COMPOSER_DRAFT);
  }
});
