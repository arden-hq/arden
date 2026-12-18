import type { ToolMeta } from "@arden-hq/loop"
import { CODE_MODE_TOOL } from "../persistence/tools/tool-roles.js"
import { renderPromptSection } from "../prompts/format.js"

const SDK_CALL = /^arden\.(.+)\.[^.]+$/u

export const renderSdkIndex = (
  tools: ReadonlyArray<ToolMeta>,
  hasTool: (name: string) => boolean
): string | undefined => {
  if (!hasTool(CODE_MODE_TOOL)) return undefined
  const counts = new Map<string, number>()
  for (const tool of tools) {
    const call = tool.host?.["sdk"]
    const namespace = typeof call === "string" ? SDK_CALL.exec(call)?.[1] : undefined
    if (namespace === undefined || !hasTool(tool.name)) continue
    counts.set(namespace, (counts.get(namespace) ?? 0) + 1)
  }
  if (counts.size === 0) return undefined
  const namespaces = [...counts.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([namespace, count]) => `${namespace} (${count})`)
    .join(", ")
  return renderPromptSection(
    "Code Mode SDK",
    [
      "Tools outside your tool list run inside `code_mode`: call `await arden.<namespace>.<fn>(args)` or `await tools.<name>(args)` with the names used in instructions. Find one with `tools.search(query)`, list a namespace with `tools.list(namespace)`, and read its signature with `tools.describe(name)` before the first call.",
      `Namespaces: ${namespaces}.`
    ].join("\n")
  )
}
