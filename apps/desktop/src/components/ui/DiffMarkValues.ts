export const WORD_DIFF_CHANGE = { added: "added", removed: "removed" } as const;
export type WordDiffChange = (typeof WORD_DIFF_CHANGE)[keyof typeof WORD_DIFF_CHANGE];
