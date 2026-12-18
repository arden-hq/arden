import type { ToolMeta } from "@arden-hq/loop"
import { CODE_MODE_TOOL, RUN_ACTION_TOOL } from "../persistence/tools/tool-roles.js"
import { renderPromptSection } from "../prompts/format.js"
import { TOOL_REACH } from "../tools/tool-catalog.js"

const SDK_CALL = /^arden\.(.+)\.[^.]+$/u

export const renderSdkIndex = (
  tools: ReadonlyArray<ToolMeta>,
  hasTool: (name: string) => boolean
): string | undefined => {
  const counts = new Map<string, number>()
  for (const tool of hasTool(CODE_MODE_TOOL) ? tools : []) {
    const call = tool.host?.["sdk"]
    const namespace = typeof call === "string" ? SDK_CALL.exec(call)?.[1] : undefined
    if (
      tool.host?.["reach"] !== TOOL_REACH.codeMode ||
      namespace === undefined ||
      !hasTool(tool.name)
    )
      continue
    counts.set(namespace, (counts.get(namespace) ?? 0) + 1)
  }
  const actions = hasTool(RUN_ACTION_TOOL)
    ? tools
        .filter((tool) => tool.host?.["reach"] === TOOL_REACH.action && hasTool(tool.name))
        .map((tool) => tool.name)
        .sort()
    : []
  if (counts.size === 0 && actions.length === 0) return undefined
  const namespaces = [...counts.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([namespace, count]) => `${namespace} (${count})`)
    .join(", ")
  return renderPromptSection(
    "Code Mode SDK",
    [
      ...(counts.size === 0
        ? []
        : [
            "Call SDK tools in `code_mode` as `await arden.<namespace>.<fn>(args)` or `await tools.<name>(args)`. Find them with `tools.search(query)`, list a namespace with `tools.list(namespace)`, and read a signature with `tools.describe(name)` before the first call.",
            `Namespaces: ${namespaces}.`
          ]),
      ...(actions.length === 0
        ? []
        : [`Direct actions (call with run_action, never from a script): ${actions.join(", ")}.`])
    ].join("\n")
  )
}
