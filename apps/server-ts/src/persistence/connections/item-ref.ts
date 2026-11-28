import { slugify } from "@arden-hq/std/slug"

const REF_TAIL = /~([0-9a-z-]{10})$/u

export const connectionItemRef = (title: string, itemId: string): string => {
  const name = slugify(title, { normalize: "nfkd-ascii", max: 40, trimCut: true, fallback: "item" })
  return `${name}~${itemId.slice(-10)}`
}

export const connectionItemRefTail = (given: string): string | undefined =>
  REF_TAIL.exec(given)?.[1]
