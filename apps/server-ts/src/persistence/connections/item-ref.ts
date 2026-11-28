import { slugify } from "@arden-hq/std/slug"

import { publicRefSuffix } from "../public-ref.js"

const REF_TOKEN = /~([0-9a-z]{10})$/u

export const connectionItemToken = (itemId: string): string => publicRefSuffix(itemId, 10)

export const connectionItemRef = (title: string, itemId: string): string => {
  const name = slugify(title, { normalize: "nfkd-ascii", max: 40, trimCut: true, fallback: "item" })
  return `${name}~${connectionItemToken(itemId)}`
}

export const connectionItemRefToken = (given: string): string | undefined =>
  REF_TOKEN.exec(given)?.[1]
