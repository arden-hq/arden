import { slugify } from "@arden-hq/std/slug"

import { publicRefSuffix } from "../public-ref.js"

const REF_SUFFIX = /~([0-9a-z]{6})$/u

export const connectionItemRef = (title: string, itemId: string): string => {
  const name = slugify(title, { normalize: "nfkd-ascii", max: 40, trimCut: true, fallback: "item" })
  return `${name}~${publicRefSuffix(itemId)}`
}

export const connectionItemRefSuffix = (given: string): string | undefined =>
  REF_SUFFIX.exec(given)?.[1]
