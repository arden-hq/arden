import type { ToolMeta } from "@arden-hq/loop"
import { CODE_MODE_TOOL, RUN_ACTION_TOOL } from "../persistence/tools/tool-roles.js"
import { renderPromptSection } from "../prompts/format.js"
import { TOOL_REACH } from "../tools/tool-catalog.js"

const SDK_CALL = /^arden\.(.+)\.[^.]+$/u

export const renderSdkIndex = (
  tools: ReadonlyArray<ToolMeta>,
  hasTool: (name: string) => boolean
): string | undefined => {
  const coreSignatures: Array<string> = []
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
    const signature = tool.host?.["sdk_signature"]
    if (typeof signature === "string") {
      coreSignatures.push(signature)
      continue
    }
    counts.set(namespace, (counts.get(namespace) ?? 0) + 1)
  }
  const actions = hasTool(RUN_ACTION_TOOL)
    ? tools
        .filter((tool) => tool.host?.["reach"] === TOOL_REACH.action && hasTool(tool.name))
        .map((tool) => tool.name)
        .sort()
    : []
  if (coreSignatures.length === 0 && counts.size === 0 && actions.length === 0) return undefined
  coreSignatures.sort((a, b) => a.localeCompare(b))
  const namespaces = [...counts.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([namespace, count]) => `${namespace} (${count})`)
    .join(", ")
  const hasSdk = coreSignatures.length > 0 || counts.size > 0
  const namespaceLabel = coreSignatures.length > 0 ? "Other namespaces" : "Namespaces"
  return renderPromptSection(
    "Code Mode SDK",
    [
      ...(hasSdk
        ? [
            "Call SDK tools in `code_mode` as `await arden.<namespace>.<fn>(args)` (all return `{ content, preview, data }`)."
          ]
        : []),
      ...(coreSignatures.length === 0
        ? []
        : ["Core functions (call directly):", ...coreSignatures.map((sig) => `- \`${sig}\``)]),
      ...(counts.size === 0
        ? []
        : [
            `${namespaceLabel}: ${namespaces}. Discover with \`tools.list(namespace)\`, \`tools.search(query)\`, or \`tools.describe(path)\`.`
          ]),
      ...(actions.length === 0
        ? []
        : [`Direct actions (call with run_action, never from a script): ${actions.join(", ")}.`])
    ].join("\n")
  )
}
