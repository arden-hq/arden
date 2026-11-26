import { existsSync, readdirSync } from "node:fs"
import reactHooks from "eslint-plugin-react-hooks"
import { defineConfig } from "oxlint"
import { markdownRendererImports, noRawInputField, pureUiImports } from "./apps/desktop/lint.boundaries.mjs"
import { baselinedOverrides } from "./tooling/lint-plugin.mjs"
import { exemptDirs, ownedBans, ownerFiles } from "./tooling/owned-behaviors.mjs"

// oxlint overrides have no `ignores`: a block that excludes files is followed
// by one that resets the rule for them. A later override replaces a rule's
// options, so every `arden/restricted-syntax` list spreads `restricted`.

const sources = "{js,mjs,cjs,ts,tsx,mts,cts}"
const allFiles = `**/*.${sources}`
const tsFiles = "**/*.{ts,tsx,mts,cts}"
const testFiles = [`**/{test,tests}/**/*.${sources}`, `**/*.test.${sources}`]
const plugin = "./tooling/lint-plugin.mjs"

const taste = {
  "no-nested-ternary": "error",
  "prefer-template": "error",
  "no-else-return": "error"
} as const

const escapeHatches = {
  "typescript/no-explicit-any": "error",
  "typescript/no-non-null-assertion": "error",
  "typescript/consistent-type-assertions": ["error", { assertionStyle: "as", objectLiteralTypeAssertions: "never" }]
} as const

const typedChecks = {
  "typescript/no-floating-promises": "error",
  "typescript/no-misused-promises": "error",
  "typescript/no-unnecessary-type-assertion": "error",
  "typescript/switch-exhaustiveness-check": [
    "error",
    { requireDefaultForNonUnion: false, considerDefaultExhaustiveForUnions: false }
  ]
} as const

const typedWorkspaces = readdirSync(`${import.meta.dirname}/apps`)
  .map((name) => `apps/${name}`)
  .filter((workspace) => existsSync(`${import.meta.dirname}/${workspace}/tsconfig.json`))

type Restriction = { selector: string; message: string }

const noEnum = {
  selector: "TSEnumDeclaration",
  message: "No enums: use a literal union, or an `as const` object with a derived union."
}
const noForTestExport = {
  selector: [
    "ExportNamedDeclaration > FunctionDeclaration[id.name=/ForTests?$/]",
    "ExportNamedDeclaration > VariableDeclaration > VariableDeclarator[id.name=/ForTests?$/]",
    "ExportSpecifier[exported.name=/ForTests?$/]"
  ].join(", "),
  message:
    "No test-only exports from implementation files: inject the state (a factory that returns a fresh instance) instead of a `*ForTest` reset."
}
const noInlineErrorMessage = {
  selector: [
    "ConditionalExpression[test.type='BinaryExpression'][test.operator='instanceof'][test.right.name='Error'][consequent.property.name='message']",
    "ConditionalExpression[test.type='BinaryExpression'][test.operator='instanceof'][test.right.name='Error'][alternate.callee.name='String']"
  ].join(", "),
  message: "Normalize a caught unknown with errorMessage(cause) from @arden-hq/std/errors."
}
const domainWords: Restriction[] = [
  {
    selector: [
      "ArrayExpression[elements.length=2]:has(> Literal[value='pending']):has(> Literal[value='running'])",
      "LogicalExpression[operator='||']:has(BinaryExpression[right.value='pending']):has(BinaryExpression[right.value='running'])",
      "TemplateElement[value.raw=/status\\s+IN\\s+\\('pending',\\s*'running'/]"
    ].join(", "),
    message:
      "Ask the run status owner: isActiveRunStatus / isForegroundRunStatus / isExecutingRunStatus (@arden-hq/protocol/runs), or the status-sets.ts lists in SQL."
  },
  {
    selector: [
      "ArrayExpression:has(> Literal[value='needs_input']):has(> Literal[value='cancelling'])",
      "SwitchCase > Literal[value='needs_input']"
    ].join(", "),
    message: "Ask the script status owner: isLiveWorkflowStatus / parseWorkflowStatus (@arden-hq/protocol/workflows)."
  },
  {
    selector: [
      "ArrayExpression:has(> Literal[value='read_only']):has(> Literal[value='allow'])",
      "LogicalExpression:has(BinaryExpression > Literal[value='read_only']):has(BinaryExpression > Literal[value='safe'])"
    ].join(", "),
    message: "Ask the approval-mode owner: APPROVAL_MODES / isApprovalMode / narrowerApprovalMode (@arden-hq/protocol/permissions)."
  },
  {
    selector:
      "BinaryExpression[right.value='user_automation']:has(MemberExpression[property.name='purpose'])",
    message: "Ask isUserAutomation(actor) (execution/authority.ts) for an actor, isUserAutomationPurpose(row.purpose) (persistence/job-classification.ts) for a row."
  },
  {
    selector: [
      "TemplateElement[value.raw=/status\\s+IN\\s+\\('open'/]",
      "TemplateElement[value.raw=/purpose\\s*=\\s*'user_automation'/]",
      "TemplateElement[value.raw=/session_type\\s*=\\s*'chat'\\s+AND\\s+(\\w+\\.)?origin_automation_id\\s+IS\\s+NULL/]"
    ].join(", "),
    message:
      "Ask the SQL fragment owner: taskOpenSql / taskUnfinishedSql (task-status-sql.ts), userAutomationSql (authority-sql.ts), userChatSql (chat-ownership.ts)."
  }
]
const desktopDomainWords: Restriction[] = [
  {
    selector: "BinaryExpression[right.value='needs_auth']:has(MemberExpression[property.name='status'])",
    message: "Ask the MCP state owner: mcpServersState / mcpServerNeedsSignIn (@arden-hq/protocol/mcp)."
  },
  {
    selector:
      "BinaryExpression[operator=/^[!=]==?$/][left.object.property.name='recent_statuses'], BinaryExpression[operator=/^[!=]==?$/][right.object.property.name='recent_statuses']",
    message: "Ask the Automation state owner: automationState (@arden-hq/protocol/automations)."
  }
]
const noDefaultFolders: Restriction = {
  selector: [
    "Identifier[name=/^(local_folders|default_cwds|code_agent_folders|localFolders|startFolder)$/]",
    "Property[key.value=/^(local_folders|default_cwds|code_agent_folders)$/]",
    "TemplateElement[value.raw=/\\b(default_cwds|local_folders|code_agent_folders)\\b/]",
    "Literal[value=/^\\$\\.(local_folders|code_agent_folders)$/]"
  ].join(", "),
  message:
    "No folder of its own for a Space, chat or run: a folder Arden may use or change is a path rule (permission_rules, kind \"path\")."
}
const baseRestricted: Restriction[] = [noEnum, noForTestExport, noInlineErrorMessage]
const noGetStateInMemo = {
  selector:
    "CallExpression[callee.name='useMemo'] > :function CallExpression[callee.property.name='getState']",
  message: "A memo that reads store state with getState() goes stale: subscribe to what it reads with a selector."
}
const restricted: Restriction[] = [...baseRestricted, ...domainWords, noDefaultFolders, noGetStateInMemo]
const restrictedSyntax = (...more: Restriction[]) => ({
  "arden/restricted-syntax": ["error", ...restricted, ...more] as const
})
const restrictedSyntaxOwner = (...more: Restriction[]) => ({
  "arden/restricted-syntax": ["error", ...baseRestricted, ...more] as const
})

const noStatusWordsCopy = {
  selector:
    "Literal[value=/isn’t allowed to do that|It no longer exists|It changed or is busy right now|couldn’t finish that right now/], Literal[regex.pattern=/HTTP/]",
  message: "A failed request's words come from statusWords / bareStatus in lib/format/actionFailure.ts."
}
const noInlineApiStatus = {
  selector:
    "LogicalExpression:has(BinaryExpression[operator='instanceof'][right.name='ApiError']):has(MemberExpression[property.name='status'])",
  message: "Read an ApiError's status through isApiStatus(error, …) in api/core.ts."
}
const desktopFailureRules = [noStatusWordsCopy, noInlineApiStatus]

// React Compiler rules: the compiler skips any component it cannot prove
// pure, so a violation is a component it may not memoize. Every rule of
// eslint-plugin-react-hooks' recommended set, its warn-level ones as errors.
// The plugin itself runs as a JS plugin (oxlint's native `react/*` port of the
// compiler rules reports a different set), under `react-hooks-js` because
// oxlint reserves `react-hooks` for its native rules.
//
// Beyond the recommended set: the categories the compiler also bails on but
// the set leaves out. `todo` is syntax the compiler cannot lower yet (a
// try/finally, `??=`), `hooks` a hook read as a value (`useStore.getState()`
// in a component), `invariant` and `syntax` its internal and parse failures.
// Each left a component shipping unmemoized, silently. The plugin bundles its
// own compiler, which passes a few shapes the build's bails on (a value block
// inside a try); apps/desktop/scripts/check-compiler.mjs runs the build's.
const COMPILER_BAILOUTS = ["todo", "hooks", "invariant", "syntax"]
const reactHooksRules = Object.fromEntries(
  [
    ...Object.keys(reactHooks.configs.recommended.rules),
    ...COMPILER_BAILOUTS.map((rule) => `react-hooks/${rule}`)
  ].map((rule) => [rule.replace(/^react-hooks\//, "react-hooks-js/"), "error"])
)

const restrictedImports = (options: object) => ({ "no-restricted-imports": ["error", options] as const })

const notchCreates =
  "The notch only shows existing Spaces and chats: reply into an open chat, answer an ask, or open it in Arden. It never creates a chat or a Space."

const destructiveCommandsImport = {
  regex: "/destructive-commands(\\.js)?$",
  message: "Declare `shellCommand` on the tool; the approval gate judges it (commandFacts)."
}

const ownedScope = [
  `apps/*/src/**/*.${sources}`,
  `apps/desktop/electron/**/*.${sources}`
]
const ownedBehaviorOverrides = [
  { files: ownedScope, rules: ownedBans("workspace") },
  { files: ["apps/desktop/src/**/*"], rules: ownedBans("renderer") },
  ...exemptDirs.map((dir) => ({ files: [`${dir}**/*`], rules: ownedBans(dir) })),
  ...ownerFiles.map((file) => ({ files: [file], rules: ownedBans(file) }))
]


export default defineConfig({
  categories: { correctness: "off" },
  plugins: [],
  options: { typeAware: true },
  ignorePatterns: ["landing/**", "apps/desktop/demo/**"],
  overrides: [
    {
      files: [allFiles],
      rules: {
        ...taste,
        ...restrictedSyntax(),
        "max-lines": ["error", { max: 800, skipBlankLines: true, skipComments: true }]
      },
      jsPlugins: [plugin]
    },
    {
      files: [tsFiles],
      plugins: ["typescript"],
      rules: {
        "typescript/ban-ts-comment": "error",
        ...escapeHatches
      }
    },
    {
      files: typedWorkspaces.map((workspace) => `${workspace}/{src,test,tests}/**/*.{ts,tsx}`),
      plugins: ["typescript"],
      rules: typedChecks
    },
    {
      files: testFiles,
      rules: { "max-lines": "off" }
    },
    {
      files: ["apps/desktop/tests/**/*.{ts,tsx}"],
      plugins: ["typescript"],
      rules: { "typescript/consistent-type-assertions": ["error", { assertionStyle: "never" }] }
    },
    {
      files: ["apps/desktop/src/**/*.{ts,tsx}"],
      plugins: ["import"],
      jsPlugins: [{ name: "react-hooks-js", specifier: "eslint-plugin-react-hooks" }],
      rules: {
        ...reactHooksRules,
        "import/first": "error"
      }
    },
    {
      // Fast Refresh: a module that exports anything but components (a hook, a
      // helper, a non-primitive constant) is invalidated whole on every edit, and
      // Vite logs "Could not Fast Refresh". Components get their own files; the
      // rest lives beside them in a .ts module. The icon exports are components
      // made by defineIcon. Options: eslint-plugin-react-refresh's `vite` preset.
      files: ["apps/desktop/src/**/*.tsx"],
      plugins: ["react"],
      rules: {
        "react/only-export-components": [
          "error",
          { allowConstantExport: true, allowCompoundComponents: true, customHOCs: ["defineIcon"] }
        ]
      }
    },
    {
      files: ["apps/desktop/src/dev/**/*"],
      plugins: ["react"],
      rules: { "react/only-export-components": "off" }
    },
    {
      files: ["apps/desktop/src/components/ui/**/*.{ts,tsx}"],
      rules: restrictedImports(pureUiImports)
    },
    {
      files: ["apps/desktop/src/**/*.{ts,tsx}"],
      rules: {
        "no-restricted-properties": [
          "error",
          ...["window", "globalThis"].map((object) => ({
            object,
            property: "ardenDesktop",
            message: "Reach the Electron bridge through the getters in @/lib/desktop/bridge."
          })),
          ...["platform", "userAgent", "userAgentData"].map((property) => ({
            object: "navigator",
            property,
            message: "The app runs on macOS only: write the macOS behavior with no platform check."
          }))
        ]
      }
    },
    {
      files: ["apps/desktop/electron/**/*.{cjs,js,mjs}"],
      rules: {
        "no-restricted-properties": [
          "error",
          {
            object: "process",
            property: "platform",
            message: "The app runs on macOS only: write the macOS behavior with no platform check."
          }
        ]
      }
    },
    {
      files: ["apps/desktop/src/lib/desktop/bridge.ts", "apps/desktop/src/dev/**/*"],
      rules: { "no-restricted-properties": "off" }
    },
    {
      files: ["apps/desktop/src/global.d.ts"],
      rules: restrictedSyntax(
        {
          selector: "TSPropertySignature[key.name=/apiKey|authorization|accessToken|refreshToken/i]",
          message: "The Electron bridge never carries credentials; they stay in Electron main."
        },
        {
          selector: "TSModuleDeclaration[id.value=/source-serif-4/]",
          message: "Nothing is set in a serif: source-serif-4 is not bundled."
        }
      )
    },
    {
      files: ["apps/desktop/electron/main.cjs", "apps/desktop/electron/local-service.cjs"],
      rules: {
        "no-restricted-globals": [
          "error",
          { name: "fetch", message: "Electron main uses mainProcessFetch (Electron net), never Node's global fetch." }
        ],
        ...restrictedSyntax({
          selector: "Property[key.name='vibrancy'][value.value='sidebar']",
          message: "The main window is opaque: no sidebar vibrancy."
        })
      }
    },
    {
      files: ["apps/desktop/src/components/ui/MarkdownRenderer.tsx"],
      rules: restrictedImports(markdownRendererImports)
    },
    {
      files: ["apps/desktop/src/{actions,api,domain,hooks,lib,session-sync,stores}/**/*.{ts,tsx}"],
      rules: restrictedSyntax(...desktopFailureRules)
    },
    {
      files: ["apps/desktop/src/{features,app}/**/*.{ts,tsx}"],
      rules: restrictedSyntax(...noRawInputField)
    },
    {
      files: ["apps/desktop/src/api/**/*.{ts,tsx}"],
      rules: restrictedSyntax(
        {
          selector:
            "ExportNamedDeclaration > TSTypeAliasDeclaration[typeAnnotation.type='TSTypeReference']:not([typeAnnotation.typeArguments])",
          message: "No type rename in api/: import or re-export the protocol type under its own name."
        },
        ...desktopFailureRules
      )
    },
    {
      files: ["apps/desktop/src/api/core.ts", "apps/desktop/src/lib/format/actionFailure.ts"],
      rules: restrictedSyntax()
    },
    {
      files: ["apps/desktop/src/**/*.{ts,tsx}", "apps/desktop/tests/**/*.{ts,tsx,jsx}"],
      rules: { "arden/source-contracts": "error" }
    },
    {
      files: ["apps/desktop/src/actions/spaces/effects.ts"],
      rules: restrictedImports({
        paths: [{ name: "react", message: "Space row effects hold no React: the runner belongs to each surface." }]
      })
    },
    {
      files: ["apps/desktop/src/domain/space/spaceActions.ts"],
      rules: restrictedImports({
        patterns: [{ regex: "^react(-dom)?(/|$)", message: "The Space action list holds no React: the host renders." }]
      })
    },
    {
      files: ["apps/desktop/src/components/domain/ActivityRows.tsx"],
      rules: restrictedImports({
        paths: [
          {
            name: "@/components/icons",
            importNames: ["Bot", "Stop"],
            message: "Trace rows draw from the StepGlyph category set (ICON_BY_KEY)."
          }
        ]
      })
    },
    {
      files: [
        "apps/desktop/src/features/sessions/components/ChatList.tsx",
        "apps/desktop/src/features/sessions/components/SpacesPlace.tsx"
      ],
      rules: restrictedImports({
        paths: [
          {
            name: "@/api/sessions",
            importNames: ["createSessionApi"],
            message: "New Chat opens the new-chat draft (navigateNewChat); the first send creates the session."
          }
        ]
      })
    },
    {
      files: ["apps/desktop/src/features/notch/**/*.{ts,tsx}"],
      rules: restrictedImports({
        patterns: [
          { regex: "(^@/|/)api/sessions(\\.[cm]?[jt]sx?)?$", importNames: ["createSessionApi", "createSpaceApi"], message: notchCreates },
          { regex: "(^@/|/)api/spaces(\\.[cm]?[jt]sx?)?$", importNames: ["createSpaceConversation"], message: notchCreates },
          { regex: "(^@/|/)actions/spaces/effects(\\.[cm]?[jt]sx?)?$", importNames: ["createSpace"], message: notchCreates },
          { regex: "(^@/|/)actions/spaces/detail(\\.[cm]?[jt]sx?)?$", importNames: ["openSpace"], message: notchCreates },
          { regex: "(^@/|/)actions/chatTask(\\.[cm]?[jt]sx?)?$", importNames: ["startChatTask"], message: notchCreates }
        ]
      })
    },
    {
      files: ["apps/desktop/src/{api,actions,domain,hooks,lib,session-sync,stores}/**/*.{ts,tsx}"],
      rules: restrictedSyntax(...desktopDomainWords)
    },
    {
      files: ["apps/desktop/src/{components,design}/**/*.{ts,tsx}"],
      rules: restrictedSyntax(...desktopDomainWords)
    },
    {
      files: ["apps/desktop/src/{features,app}/**/*.{ts,tsx}"],
      rules: restrictedSyntax(...noRawInputField, ...desktopDomainWords)
    },
    {
      files: ["apps/desktop/src/domain/activity/workflow-execution.ts"],
      rules: restrictedSyntaxOwner(...desktopDomainWords)
    },
    {
      files: ["**/scripts/**/*.{mjs,cjs,js}", ...testFiles],
      rules: restrictedSyntaxOwner()
    },
    ...baselinedOverrides,
    ...ownedBehaviorOverrides
  ]
})
