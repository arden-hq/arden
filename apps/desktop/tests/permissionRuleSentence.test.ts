import { expect, test } from "bun:test";
import { RULE_SENTENCE, ruleSentence, ruleText } from "../src/domain/approval/ruleSentence";

test("a words rule is plain text with no code part", () => {
  const sentence = ruleSentence({ kind: "words", text: "Never email my boss" });
  expect(sentence).toEqual({ kind: RULE_SENTENCE.plain, text: "Never email my boss" });
  expect(ruleText(sentence)).toBe("Never email my boss");
});

test("a command rule keeps its code part", () => {
  const sentence = ruleSentence({ kind: "command", words: "git status" });
  expect(sentence.kind).toBe(RULE_SENTENCE.code);
  expect(ruleText(sentence)).toBe("Run git status");
});
