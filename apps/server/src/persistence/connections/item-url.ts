import { SIGNAL_SOURCE } from "@arden-hq/protocol/signals"
import type { ConnectionItemDetail } from "./store.js"

const GITHUB_SUBJECT = /^([^/\s#]+\/[^/\s#]+)#(\d+)$/u

export const githubItemUrl = (threadKey: string): string | undefined => {
  const match = GITHUB_SUBJECT.exec(threadKey)
  return match === null ? undefined : `https://github.com/${match[1]}/issues/${match[2]}`
}

export const connectionItemUrl = (item: {
  readonly source: string
  readonly threadKey: string | null
  readonly detail?: ConnectionItemDetail | undefined
}): string | undefined => {
  const detailUrl = item.detail?.["url"]
  if (typeof detailUrl === "string" && detailUrl.length > 0) return detailUrl
  if (item.source === SIGNAL_SOURCE.github && item.threadKey !== null)
    return githubItemUrl(item.threadKey)
  return undefined
}
