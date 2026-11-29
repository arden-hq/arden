import { CONTENT_BLOCK_TYPE } from "@arden-hq/loop"
import { Predicate } from "effect"

export const textBefore = (text: string, separator: string): string => {
  const end = text.indexOf(separator)
  return end === -1 ? text : text.slice(0, end)
}

export const extractContentText = (
  value: unknown,
  options?: { readonly separator?: string; readonly textBlocksOnly?: boolean }
): string => {
  if (Predicate.isString(value)) return value
  if (!Array.isArray(value)) return ""
  const separator = options?.separator ?? "\n\n"
  const textOnly = options?.textBlocksOnly ?? false
  return value
    .filter(Predicate.isObject)
    .flatMap((block) =>
      Predicate.isString(block.text) && (!textOnly || block.type === CONTENT_BLOCK_TYPE.text)
        ? [block.text]
        : []
    )
    .join(separator)
}

export const contentText = (value: unknown): string => extractContentText(value)
