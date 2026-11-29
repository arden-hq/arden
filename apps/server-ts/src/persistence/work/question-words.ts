const QUESTION_ID = /question:[0-9a-f]{6,}…?/g
const QUESTION_ID_FIELD_FIRST = /\\?"question_id\\?"\s*:\s*\\?"question:[0-9a-f]{6,}…?\\?"\s*,\s*/g
const QUESTION_ID_FIELD_LAST = /\s*,\s*\\?"question_id\\?"\s*:\s*\\?"question:[0-9a-f]{6,}…?\\?"/g
const QUESTION_ID_FIELD_ONLY = /\\?"question_id\\?"\s*:\s*\\?"question:[0-9a-f]{6,}…?\\?"/g

export const UNKNOWN_QUESTION_WORDS = "an earlier question"

export const questionIds = (text: string): ReadonlyArray<string> => [
  ...new Set(text.match(QUESTION_ID) ?? [])
]

export const withQuestionWords = (
  text: string,
  prompts: ReadonlyMap<string, string> = new Map()
): string =>
  text
    .replace(QUESTION_ID_FIELD_FIRST, "")
    .replace(QUESTION_ID_FIELD_LAST, "")
    .replace(QUESTION_ID_FIELD_ONLY, "")
    .replace(QUESTION_ID, (id) => {
      const prompt = prompts.get(id)
      return prompt === undefined ? UNKNOWN_QUESTION_WORDS : `"${prompt}"`
    })
