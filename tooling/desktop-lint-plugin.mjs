import { globSync, readFileSync } from "node:fs"
import { relative, resolve } from "node:path"
import { contractsFor } from "../apps/desktop/lint.contracts.mjs"
import {
  allowedComment,
  allowsUndefined,
  bundlerHooks,
  cleansCharacters,
  cutsToLength,
  idMethods,
  idName,
  isFunction,
  isMadeUpDefault,
  isStringLiteral,
  isTimingCall,
  memberName,
  objectName,
  optionalSchemas,
  sources,
  testEscapes,
  testFiles,
  testRoot,
  timingCalls,
  unwrap
} from "./lint-ast.mjs"

const repoRoot = resolve(import.meta.dirname, "..")

const listenersFor = (pairs, context) => {
  const listeners = {}
  for (const [selector, message, matches] of pairs) {
    const previous = listeners[selector]
    listeners[selector] = (node) => {
      previous?.(node)
      if (matches !== undefined && !matches(node)) return
      context.report({ node, message })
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

const noCommentsMessage =
  "No comments in code: put the reason in the commit message or the PR. Allowed: a comment that cites its source (an issue, RFC or vendor link) for a constraint code cannot express, a license header, `prettier-ignore`, `oxlint-disable… -- reason`, `@ts-expect-error reason`, and JSDoc type tags in .js/.mjs/.cjs files"

const longFileLines = 1000

const classNames = new Set(
  globSync("apps/desktop/src/**/*.{css,ts,tsx}", { cwd: repoRoot }).flatMap((file) => {
    const pattern = file.endsWith(".css")
      ? /\.([A-Za-z][\w-]*_[\w-]*)/g
      : /(?<![.\\\w-])([A-Za-z][\w-]*_[\w-]*)/g
    return [...readFileSync(resolve(repoRoot, file), "utf8").matchAll(pattern)].map((match) => match[1])
  })
)

const spellings = (text) => [
  text,
  ...[...text.matchAll(/_/g)].map((match) => text.slice(0, match.index)).filter((name) => name.includes("_"))
]

const classTextOf = (node) => {
  if (node.type === "TemplateElement") {
    const tag = node.parent?.parent
    const raw = tag?.type === "TaggedTemplateExpression" && tag.tag.type === "MemberExpression"
    return raw ? node.value.raw : node.value.cooked
  }
  return typeof node.value === "string" ? node.value : ""
}

export const baselinedRules = [
  {
    rule: "tailwind-class-selector",
    files: ["apps/desktop/src/**/*.{ts,tsx}"],
    ignores: [],
    message:
      "Tailwind reads an unescaped underscore in an arbitrary selector as a space, so this selector names a descendant element and never matches the class: write each underscore of the class name as a backslash and underscore inside a String.raw template or a JSX attribute",
    description: "An arbitrary Tailwind selector that names a stylesheet class spells its underscores so they survive.",
    collect: (_context, found) => {
      const check = (node) => {
        for (const token of classTextOf(node).split(/\s+/))
          if (token.includes("["))
            for (const match of token.matchAll(/\.([A-Za-z][\w-]*_[\w-]*)/g))
              if (spellings(match[1]).some((name) => classNames.has(name)) && !found.some((place) => place.node === node)) found.push({ node })
      }
      return { Literal: check, TemplateElement: check }
    }
  },
  {
    rule: "tailwind-named-text-size",
    files: ["apps/desktop/src/**/*.{ts,tsx}"],
    ignores: [],
    message:
      "Tailwind's named text sizes also set Tailwind's own line-height, which no Arden token defines: use the font-size-only Arden size (text-metadata, text-label, text-body, text-lede, text-subsection, which follow the reading size, or text-fixed-metadata, text-fixed-label, text-fixed-body, text-fixed-subsection, which do not) and say the line-height with a leading utility when the element needs one",
    description: "Class names use Arden's font-size tokens, never text-2xs, text-xs, text-sm, text-base or text-lg.",
    collect: (_context, found) => {
      const check = (node) => {
        if (classTextOf(node).split(/\s+/).some((token) => /(?:^|:)text-(?:2xs|xs|sm|base|lg)$/.test(token)) && !found.some((place) => place.node === node)) found.push({ node })
      }
      return { Literal: check, TemplateElement: check }
    }
  },
  {
    rule: "tailwind-typed-arbitrary",
    files: ["apps/desktop/src/**/*.{ts,tsx}"],
    ignores: [],
    message:
      "Tailwind guesses the property of an untyped arbitrary value: text-[var(--x)] is always a color and font-[inherit] is a font family. Name the type, as in text-[length:var(--text-lede)], text-[color:var(--accent-ink)] or font-[weight:inherit], or use the type utility, as in type-[inherit]",
    description: "Arbitrary text, font, border, outline, stroke and decoration values that hold a variable or a keyword say their type.",
    collect: (_context, found) => {
      const check = (node) => {
        if (classTextOf(node).split(/\s+/).some((token) => /(?:^|:)(?:text|font|border(?:-[xytrblse])?|outline|stroke|decoration)-\[(?:var\(|inherit\]|initial\]|unset\]|currentcolor\])/i.test(token)) && !found.some((place) => place.node === node)) found.push({ node })
      }
      return { Literal: check, TemplateElement: check }
    }
  },
  {
    rule: "tailwind-font-shorthand",
    files: ["apps/desktop/src/**/*.{ts,tsx}"],
    ignores: [],
    message:
      "Tailwind sorts an arbitrary [font:...] after every font-size, line-height, font-weight and tracking utility, so the shorthand silently resets them: write type-meta (any --type-* token) or type-[...] for a literal shorthand, which sorts first",
    description: "The font shorthand is written with the type utility, never as an arbitrary [font:...] property.",
    collect: (_context, found) => {
      const check = (node) => {
        if (classTextOf(node).split(/\s+/).some((token) => /(?:^|:)\[font:/.test(token)) && !found.some((place) => place.node === node)) found.push({ node })
      }
      return { Literal: check, TemplateElement: check }
    }
  },
  {
    rule: "no-orphan-table",
    files: ["**/*.{ts,tsx,mts,cts}"],
    ignores: [],
    message:
      "A table of string values owns a type: derive it in the same file with `type Name = (typeof TABLE)[keyof typeof TABLE]` and type the fields that hold the value with it",
    description: "A top-level as-const string table has a typeof reference in its file.",
    collect: (context, found) => ({
      "Program:exit": (program) => {
        const text = context.sourceCode.getText()
        for (const statement of program.body) {
          const declaration =
            statement.type === "ExportNamedDeclaration" ? statement.declaration : statement
          if (declaration?.type !== "VariableDeclaration") continue
          for (const item of declaration.declarations) {
            if (item.id.type !== "Identifier" || item.init === null) continue
            const wrapped =
              item.init.type === "TSSatisfiesExpression" ? item.init.expression : item.init
            if (wrapped.type !== "TSAsExpression") continue
            const init = unwrap(item.init)
            if (init.type !== "ObjectExpression" || init.properties.length === 0) continue
            if (
              !init.properties.every(
                (property) => property.type === "Property" && isStringLiteral(property.value)
              )
            )
              continue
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
    rule: "no-raw-timing",
    files: [`apps/desktop/src/**/*.${sources}`],
    ignores: ["apps/desktop/src/lib/{react,dom,motion}/**"],
    message:
      "useEffect, useLayoutEffect and raw timers live only in helpers under src/lib/react, src/lib/dom and src/lib/motion. Use one (useLatest, startVisiblePoll, the motion tokens) or add a helper there",
    description: "No useEffect or raw timer outside the helper folders.",
    collect: (_context, found) => {
      const aliases = new Set()
      return {
        ImportSpecifier: (node) => {
          const imported = node.imported.type === "Identifier" ? node.imported.name : node.imported.value
          if (timingCalls.has(imported)) aliases.add(node.local.name)
        },
        CallExpression: (node) => {
          if (isTimingCall(node.callee, aliases)) found.push({ node: node.callee })
        }
      }
    }
  },
  {
    rule: "no-shared-sibling-key",
    files: [`apps/desktop/src/**/*.tsx`],
    ignores: [],
    message:
      "Two siblings in one JSX list share this key, so React cannot tell them apart. Wrap the parts that reset together in one keyed Fragment, or key each part on its own",
    description: "Siblings in one JSX list never share a key expression.",
    collect: (context, found) => {
      const keyOf = (node) => {
        if (node?.type !== "JSXElement") return undefined
        const attribute = node.openingElement.attributes.find(
          (item) => item.type === "JSXAttribute" && item.name.name === "key"
        )
        return attribute?.value?.type === "JSXExpressionContainer"
          ? attribute.value.expression
          : attribute?.value
      }
      const keysIn = (node) => {
        if (node?.type === "JSXExpressionContainer") return keysIn(node.expression)
        if (node?.type === "LogicalExpression") return keysIn(node.right)
        if (node?.type === "ConditionalExpression")
          return [...keysIn(node.consequent), ...keysIn(node.alternate)]
        const key = keyOf(node)
        return key === undefined ? [] : [key]
      }
      const check = (node) => {
        const seen = new Map()
        for (const child of node.children) {
          const texts = new Set()
          for (const key of keysIn(child)) {
            const text = context.sourceCode.getText(key)
            if (texts.has(text)) continue
            texts.add(text)
            if (seen.has(text)) found.push({ node: key })
            else seen.set(text, key)
          }
        }
      }
      return { JSXElement: check, JSXFragment: check }
    }
  },
  {
    rule: "no-raw-json",
    files: [`**/*.${sources}`],
    ignores: [
      "apps/desktop/src/api/core.ts",
      "apps/desktop/electron/api-response.cjs",
      "apps/desktop/electron/preload.ts",
      "tooling/json-edge.mjs",
      "apps/desktop/src/public/theme-boot.js",
      "apps/desktop/src/features/chat/lib/visualization-tip.js"
    ],
    message:
      "Outside data is parsed once, at the edge: use apiDecoded (src/api/core.ts) or electron/api-response.cjs for the engine's HTTP, or a protocol decoder or schema for anything else",
    description: "Outside data is parsed once, at the edge.",
    collect: (_context, found) => ({
      CallExpression: (node) => {
        const callee = node.callee
        if (callee.type !== "MemberExpression") return
        const isParse = objectName(callee.object) === "JSON" && memberName(callee) === "parse"
        const isBodyJson = memberName(callee) === "json" && node.arguments.length === 0
        if (isParse || isBodyJson) found.push({ node })
      }
    })
  },
  {
    rule: "no-id-parsing",
    files: [`**/*.${sources}`],
    ignores: [],
    message:
      "Ids carry no meaning: never read a prefix or a part out of an id or ref. Keep the fact in its own typed field",
    description: "No reading parts out of ids.",
    collect: (_context, found) => {
      const moduleFileParameters = new Set()
      return {
        Property: (node) => {
          if (
            node.key.type !== "Identifier" ||
            !bundlerHooks.has(node.key.name) ||
            !isFunction(node.value)
          )
            return
          for (const parameter of node.value.params)
            if (parameter.type === "Identifier") moduleFileParameters.add(parameter.name)
        },
        CallExpression: (node) => {
          const callee = node.callee
          if (callee.type !== "MemberExpression" || callee.computed || !idMethods.has(callee.property.name))
            return
          if (
            cutsToLength(callee.property.name, node.arguments) ||
            cleansCharacters(callee.property.name, node.arguments)
          )
            return
          const name = objectName(callee.object)
          if (name !== undefined && idName.test(name) && !moduleFileParameters.has(name))
            found.push({ node })
        }
      }
    }
  },
  {
    rule: "no-made-up-default",
    files: [`**/*.${sources}`],
    ignores: [],
    message:
      "Don't invent an id, key or index for missing data (`id ?? ''`, `index ?? -1`): handle the missing case, or make the field required",
    description: "No invented fallbacks.",
    collect: (_context, found) => ({
      LogicalExpression: (node) => {
        if ((node.operator === "??" || node.operator === "||") && isMadeUpDefault(node))
          found.push({ node })
      }
    })
  },
  {
    rule: "no-optional-shared-field",
    files: [`apps/desktop/src/{domain,stores}/**/*.${sources}`],
    ignores: [],
    message:
      "Shared types have no optional fields: give each state its own shape in a union with one tag, so a missing field can't mean two things",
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
          if (
            exported > 0 &&
            callee.type === "MemberExpression" &&
            objectName(callee.object) === "Schema" &&
            optionalSchemas.has(memberName(callee))
          )
            found.push({ node })
        }
      }
    }
  },
  {
    rule: "no-import-star",
    files: [`**/*.${sources}`],
    ignores: [],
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
    message: "An exported function states its return type",
    description: "Exported functions declare return types.",
    collect: (_context, found) => ({
      ExportDefaultDeclaration: (node) => {
        const declaration = node.declaration
        if (
          (declaration.type === "FunctionDeclaration" || isFunction(declaration)) &&
          declaration.returnType == null
        )
          found.push({ node: declaration })
      },
      ExportNamedDeclaration: (node) => {
        const declaration = node.declaration
        if (declaration === null) return
        if (declaration.type === "FunctionDeclaration" && declaration.returnType == null)
          found.push({ node: declaration.id ?? declaration })
        if (declaration.type !== "VariableDeclaration") return
        for (const declarator of declaration.declarations)
          if (
            isFunction(declarator.init) &&
            declarator.init.returnType == null &&
            declarator.id.typeAnnotation == null
          )
            found.push({ node: declarator.id })
      }
    })
  },
  {
    rule: "no-long-file",
    files: [`**/*.${sources}`],
    ignores: [],
    message: `A file stays under ${longFileLines} non-blank lines, one report per extra line: split it by responsibility (the hard limit is 1200)`,
    description: `Files stay under ${longFileLines} lines.`,
    collect: (context, found) => ({
      "Program:exit": (node) => {
        const extra =
          context.sourceCode.lines.filter((line) => line.trim() !== "").length - longFileLines
        for (let line = 0; line < extra; line += 1) found.push({ node, loc: { line: 1, column: 0 } })
      }
    })
  },
  {
    rule: "no-test-escape",
    files: testFiles,
    ignores: [],
    message:
      "No skipped, focused or retried tests: fix the cause, or delete the test and say why in the commit",
    description: "No test escape hatches.",
    collect: (_context, found) => ({
      MemberExpression: (node) => {
        if (testEscapes.has(memberName(node)) && testRoot(node.object)) found.push({ node })
      },
      CallExpression: (node) => {
        if (!testRoot(node.callee)) return
        for (const argument of node.arguments)
          if (argument.type === "ObjectExpression")
            for (const property of argument.properties)
              if (
                property.type === "Property" &&
                ["retry", "repeats"].includes(
                  property.key.type === "Identifier" ? property.key.name : property.key.value
                )
              )
                found.push({ node: property })
      }
    })
  }
]

export const baselinedOverrides = baselinedRules.flatMap(({ rule, files, ignores }) => [
  { files, rules: { [`arden/${rule}`]: "error" } },
  ...(ignores.length === 0 ? [] : [{ files: ignores, rules: { [`arden/${rule}`]: "off" } }])
])

const ardenRule = ({ message, description, collect }) => ({
  meta: { type: "suggestion", docs: { description } },
  create: (context) => {
    const found = []
    const listeners = collect(context, found)
    const collectExit = listeners["Program:exit"]
    return {
      ...listeners,
      "Program:exit": (node) => {
        collectExit?.(node)
        for (const place of found) context.report({ ...place, message })
      }
    }
  }
})

export default {
  meta: { name: "arden" },
  rules: {
    "restricted-syntax": restrictedSyntax,
    "restricted-owner": restrictedSyntax,
    "source-contracts": sourceContracts,
    ...Object.fromEntries(baselinedRules.map((row) => [row.rule, ardenRule(row)]))
  }
}
