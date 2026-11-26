import { relative, resolve } from "node:path"
import { contractsFor } from "../apps/desktop/lint.contracts.mjs"
import { readJsonFileSync } from "./json-edge.mjs"
import { ENV_FLAG } from "./node-values.mjs"
import { MEMBER_NAME, OBJECT_NAME, OPERATOR, AST_NODE_TYPE, allowedComment, allowsUndefined, bundlerHooks, cleansCharacters, compareOperators, cutsToLength, idMethods, idName, isFunction, isMadeUpDefault, isStringLiteral, isTimingCall, isTypeof, memberName, objectName, optionalSchemas, sources, testEscapes, testFiles, testRoot, timingCalls, unwrap } from "./lint-ast.mjs"

const repoRoot = resolve(import.meta.dirname, "..")

const countAll = process.env.ARDEN_CONTRACT_COUNT === ENV_FLAG.on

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
  node.type === AST_NODE_TYPE.templateLiteral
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

const noCommentsMessage =
  "No comments in code: put the reason in the commit message or the PR. Allowed: a comment that cites its source (an issue, RFC or vendor link) for a constraint code cannot express, a license header, `prettier-ignore`, `oxlint-disable… -- reason`, `@ts-expect-error reason`, and JSDoc type tags in .js/.mjs/.cjs files"

const noStringCompareMessage =
  "Compare with a named constant from the value's owner (an `as const` list or object, or its type guard), not a bare string"

const longFileLines = 500

export const baselinedRules = [
  {
    rule: "no-orphan-table",
    files: ["**/*.{ts,tsx,mts,cts}"],
    ignores: ["apps/desktop/src/lib/protocolValues/**"],
    baseline: "tooling/baselines/orphan-tables.json",
    message: "A table of string values owns a type: derive it in the same file with `type Name = (typeof TABLE)[keyof typeof TABLE]` and type the fields that hold the value with it",
    description: "A top-level as-const string table has a typeof reference in its file.",
    collect: (context, found) => ({
      "Program:exit": (program) => {
        const text = context.sourceCode.getText()
        for (const statement of program.body) {
          const declaration = statement.type === AST_NODE_TYPE.exportNamedDeclaration ? statement.declaration : statement
          if (declaration?.type !== AST_NODE_TYPE.variableDeclaration) continue
          for (const item of declaration.declarations) {
            if (item.id.type !== AST_NODE_TYPE.identifier || item.init === null) continue
            const wrapped = item.init.type === AST_NODE_TYPE.tsSatisfiesExpression ? item.init.expression : item.init
            if (wrapped.type !== AST_NODE_TYPE.tsAsExpression) continue
            const init = unwrap(item.init)
            if (init.type !== AST_NODE_TYPE.objectExpression || init.properties.length === 0) continue
            if (!init.properties.every((property) => property.type === AST_NODE_TYPE.property && isStringLiteral(property.value))) continue
            if (!new RegExp(`typeof ${item.id.name}\\b`).test(text)) found.push({ node: item })
          }
        }
      }
    })
  },
  {
    rule: "no-comments",
    files: [`**/*.${sources}`],
    ignores: [],
    baseline: "tooling/baselines/comments.json",
    message: noCommentsMessage,
    description: "No comments in code.",
    collect: (context, found) => ({
      "Program:exit": () => {
        const path = relative(repoRoot, resolve(context.filename))
        for (const comment of context.sourceCode.getAllComments())
          if (!allowedComment(comment, path)) found.push({ loc: comment.loc })
      }
    })
  },
  {
    rule: "no-string-compare",
    files: [`**/*.${sources}`],
    ignores: [],
    baseline: "tooling/baselines/string-compares.json",
    message: noStringCompareMessage,
    description: "No compares against a bare string.",
    collect: (_context, found) => ({
      BinaryExpression: (node) => {
        if (!compareOperators.has(node.operator)) return
        const [literal, other] = isStringLiteral(node.right) ? [node.right, node.left] : [node.left, node.right]
        if (isStringLiteral(literal) && !isTypeof(other)) found.push({ node })
      },
      SwitchStatement: (node) => {
        if (isTypeof(node.discriminant)) return
        for (const branch of node.cases) if (branch.test !== null && isStringLiteral(branch.test)) found.push({ node: branch.test })
      }
    })
  },
  {
    rule: "no-raw-timing",
    files: [`apps/desktop/src/**/*.${sources}`],
    ignores: ["apps/desktop/src/lib/{react,dom,motion}/**"],
    baseline: "tooling/baselines/raw-timing.json",
    message: "useEffect, useLayoutEffect and raw timers live only in helpers under src/lib/react, src/lib/dom and src/lib/motion. Use one (useLatest, startVisiblePoll, the motion tokens) or add a helper there",
    description: "No useEffect or raw timer outside the helper folders.",
    collect: (_context, found) => {
      const aliases = new Set()
      return {
        ImportSpecifier: (node) => {
          const imported = node.imported.type === AST_NODE_TYPE.identifier ? node.imported.name : node.imported.value
          if (timingCalls.has(imported)) aliases.add(node.local.name)
        },
        CallExpression: (node) => {
          if (isTimingCall(node.callee, aliases)) found.push({ node: node.callee })
        }
      }
    }
  },
  {
    rule: "no-raw-json",
    files: [`**/*.${sources}`],
    ignores: [
      "apps/desktop/src/api/core.ts",
      "apps/desktop/electron/api-response.cjs",
      "apps/desktop/electron/preload.cjs",
      "tooling/json-edge.mjs",
      "apps/desktop/src/public/theme-boot.js",
      "apps/desktop/src/features/chat/lib/visualization-tip.js"
    ],
    baseline: "tooling/baselines/raw-json.json",
    message: "Outside data is parsed once, at the edge: use apiDecoded (src/api/core.ts) or electron/api-response.cjs for the engine's HTTP, or a protocol decoder or schema for anything else",
    description: "Outside data is parsed once, at the edge.",
    collect: (_context, found) => ({
      CallExpression: (node) => {
        const callee = node.callee
        if (callee.type !== AST_NODE_TYPE.memberExpression) return
        const isParse = objectName(callee.object) === OBJECT_NAME.json && memberName(callee) === MEMBER_NAME.parse
        const isBodyJson = memberName(callee) === MEMBER_NAME.json && node.arguments.length === 0
        if (isParse || isBodyJson) found.push({ node })
      }
    })
  },
  {
    rule: "no-id-parsing",
    files: [`**/*.${sources}`],
    ignores: [],
    baseline: "tooling/baselines/id-parsing.json",
    message: "Ids carry no meaning: never read a prefix or a part out of an id or ref. Keep the fact in its own typed field",
    description: "No reading parts out of ids.",
    collect: (_context, found) => {
      const moduleFileParameters = new Set()
      return {
        Property: (node) => {
          if (node.key.type !== AST_NODE_TYPE.identifier || !bundlerHooks.has(node.key.name) || !isFunction(node.value)) return
          for (const parameter of node.value.params) if (parameter.type === AST_NODE_TYPE.identifier) moduleFileParameters.add(parameter.name)
        },
        CallExpression: (node) => {
          const callee = node.callee
          if (callee.type !== AST_NODE_TYPE.memberExpression || callee.computed || !idMethods.has(callee.property.name)) return
          if (cutsToLength(callee.property.name, node.arguments) || cleansCharacters(callee.property.name, node.arguments)) return
          const name = objectName(callee.object)
          if (name !== undefined && idName.test(name) && !moduleFileParameters.has(name)) found.push({ node })
        }
      }
    }
  },
  {
    rule: "no-made-up-default",
    files: [`**/*.${sources}`],
    ignores: [],
    baseline: "tooling/baselines/made-up-defaults.json",
    message: "Don't invent an id, key or index for missing data (`id ?? ''`, `index ?? -1`): handle the missing case, or make the field required",
    description: "No invented fallbacks.",
    collect: (_context, found) => ({
      LogicalExpression: (node) => {
        if ((node.operator === OPERATOR.questionQuestion || node.operator === OPERATOR.pipePipe) && isMadeUpDefault(node)) found.push({ node })
      }
    })
  },
  {
    rule: "no-optional-shared-field",
    files: [`apps/desktop/src/{domain,stores}/**/*.${sources}`],
    ignores: [],
    baseline: "tooling/baselines/optional-fields.json",
    message: "Shared types have no optional fields: give each state its own shape in a union with one tag, so a missing field can't mean two things",
    description: "No optional fields in shared types.",
    collect: (_context, found) => {
      let exported = 0
      let declaring = 0
      return {
        ExportNamedDeclaration: () => {
          exported += 1
        },
        "ExportNamedDeclaration:exit": () => {
          exported -= 1
        },
        TSTypeAliasDeclaration: () => {
          declaring += 1
        },
        "TSTypeAliasDeclaration:exit": () => {
          declaring -= 1
        },
        TSInterfaceDeclaration: () => {
          declaring += 1
        },
        "TSInterfaceDeclaration:exit": () => {
          declaring -= 1
        },
        TSPropertySignature: (node) => {
          if ((exported > 0 || declaring > 0) && (node.optional || allowsUndefined(node)))
            found.push({ node })
        },
        CallExpression: (node) => {
          const callee = node.callee
          if (exported > 0 && callee.type === AST_NODE_TYPE.memberExpression && objectName(callee.object) === OBJECT_NAME.schema && optionalSchemas.has(memberName(callee))) found.push({ node })
        }
      }
    }
  },
  {
    rule: "no-import-star",
    files: [`**/*.${sources}`],
    ignores: [],
    baseline: "tooling/baselines/import-star.json",
    message: "Import the names you use, not the whole module (`import * as`)",
    description: "No namespace imports.",
    collect: (_context, found) => ({
      ImportNamespaceSpecifier: (node) => {
        found.push({ node })
      }
    })
  },
  {
    rule: "no-untyped-export",
    files: [`**/*.{ts,tsx,mts,cts}`],
    ignores: [],
    baseline: "tooling/baselines/untyped-exports.json",
    message: "An exported function states its return type",
    description: "Exported functions declare return types.",
    collect: (_context, found) => ({
      ExportDefaultDeclaration: (node) => {
        const declaration = node.declaration
        if ((declaration.type === AST_NODE_TYPE.functionDeclaration || isFunction(declaration)) && declaration.returnType == null) found.push({ node: declaration })
      },
      ExportNamedDeclaration: (node) => {
        const declaration = node.declaration
        if (declaration === null) return
        if (declaration.type === AST_NODE_TYPE.functionDeclaration && declaration.returnType == null) found.push({ node: declaration.id ?? declaration })
        if (declaration.type !== AST_NODE_TYPE.variableDeclaration) return
        for (const declarator of declaration.declarations)
          if (isFunction(declarator.init) && declarator.init.returnType == null && declarator.id.typeAnnotation == null) found.push({ node: declarator.id })
      }
    })
  },
  {
    rule: "no-long-file",
    files: [`**/*.${sources}`],
    ignores: [],
    baseline: "tooling/baselines/long-files.json",
    message: `A file stays under ${longFileLines} non-blank lines, one report per extra line: split it by responsibility (the hard limit is 800)`,
    description: "Files stay under 500 lines.",
    collect: (context, found) => ({
      "Program:exit": (node) => {
        const extra = context.sourceCode.lines.filter((line) => line.trim() !== "").length - longFileLines
        for (let line = 0; line < extra; line += 1) found.push({ node, loc: { line: 1, column: 0 } })
      }
    })
  },
  {
    rule: "no-test-escape",
    files: testFiles,
    ignores: [],
    baseline: "tooling/baselines/test-escapes.json",
    message: "No skipped, focused or retried tests: fix the cause, or delete the test and say why in the commit",
    description: "No test escape hatches.",
    collect: (_context, found) => ({
      MemberExpression: (node) => {
        if (testEscapes.has(memberName(node)) && testRoot(node.object)) found.push({ node })
      },
      CallExpression: (node) => {
        if (!testRoot(node.callee)) return
        for (const argument of node.arguments)
          if (argument.type === AST_NODE_TYPE.objectExpression)
            for (const property of argument.properties)
              if (property.type === AST_NODE_TYPE.property && ["retry", "repeats"].includes(property.key.type === AST_NODE_TYPE.identifier ? property.key.name : property.key.value)) found.push({ node: property })
      }
    })
  }
]

export const baselinedOverrides = baselinedRules.flatMap(({ rule, files, ignores }) => [
  { files, rules: { [`arden/${rule}`]: "error" } },
  ...(ignores.length === 0 ? [] : [{ files: ignores, rules: { [`arden/${rule}`]: "off" } }])
])

const baselinedRule = ({ baseline, message, description, collect }) => {
  const counts = readJsonFileSync(resolve(repoRoot, baseline))
  return {
    meta: { type: "suggestion", docs: { description: `${description} Old cases stay in ${baseline} until removed.` } },
    create: (context) => {
      const found = []
      const listeners = collect(context, found)
      const collectExit = listeners["Program:exit"]
      return {
        ...listeners,
        "Program:exit": (node) => {
          collectExit?.(node)
          const path = relative(repoRoot, resolve(context.filename))
          const allowed = countAll || typeof counts[path] !== "number" ? 0 : counts[path]
          if (found.length <= allowed) return
          const text = allowed === 0 ? message : `${message} (this file's baseline is ${allowed}: ${baseline})`
          for (const place of found.slice(allowed)) context.report({ ...place, message: text })
        }
      }
    }
  }
}

export default {
  meta: { name: "arden" },
  rules: {
    "restricted-syntax": restrictedSyntax,
    "restricted-owner": restrictedSyntax,
    "source-contracts": sourceContracts,
    ...Object.fromEntries(baselinedRules.map((row) => [row.rule, baselinedRule(row)]))
  }
}
