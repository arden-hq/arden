// The repo's own oxlint JS plugin (`arden/*`, oxlint.config.ts): the two
// rules oxlint has no native form of. Both report every match of an ESLint
// selector, which oxlint's JS plugin API evaluates as ESLint does.
import { contractsFor } from "../apps/desktop/lint.contracts.mjs"

const listenersFor = (pairs, context) => {
  const listeners = {}
  for (const [selector, message, matches, allowed] of pairs) {
    const previous = listeners[selector]
    let seen = 0
    listeners[selector] = (node) => {
      previous?.(node)
      if (matches !== undefined && !matches(node)) return
      seen += 1
      if (allowed === undefined) context.report({ node, message })
      else if (seen > allowed)
        context.report({ node, message: `${message} (this file's baseline is ${allowed}: tooling/baselines/contracts.json)` })
    }
  }
  return listeners
}

const stringText = (node) =>
  node.type === "TemplateLiteral"
    ? node.quasis.map((quasi) => quasi.value.raw).join("${}")
    : node.value
const textListeners = (pattern, message) => {
  const regex = new RegExp(pattern, "i")
  const matches = (node) => regex.test(stringText(node))
  return [
    ["TemplateLiteral", message, matches],
    ["Literal[value=/./]", message, (node) => typeof node.value === "string" && matches(node)]
  ]
}

const restrictedSyntax = {
  meta: {
    type: "suggestion",
    docs: { description: "Syntax this repo bans, as ESLint selectors (oxlint.config.ts)." },
    schema: {
      type: "array",
      items: {
        type: "object",
        properties: {
          selector: { type: "string" },
          pattern: { type: "string" },
          message: { type: "string" }
        },
        required: ["message"],
        oneOf: [{ required: ["selector"] }, { required: ["pattern"] }],
        additionalProperties: false
      }
    }
  },
  create: (context) =>
    listenersFor(
      context.options.flatMap(({ selector, pattern, message }) =>
        pattern === undefined ? [[selector, message]] : textListeners(pattern, message)
      ),
      context
    )
}

const sourceContracts = {
  meta: {
    type: "problem",
    docs: { description: "Structural contracts of desktop source files (apps/desktop/lint.contracts.mjs)." }
  },
  create: (context) => listenersFor(contractsFor(context.filename), context)
}

export default {
  meta: { name: "arden" },
  rules: {
    "restricted-syntax": restrictedSyntax,
    "restricted-owner": restrictedSyntax,
    "source-contracts": sourceContracts
  }
}
