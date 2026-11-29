/**
 * @typedef {({ selector: string, pattern?: never } | { pattern: string, selector?: never }) & {
 *   message: string
 *   owners: string[]
 *   exempt?: string[]
 *   exemptDirs?: string[]
 *   serverOnly?: true
 * }} OwnedBehavior
 */

const migrationsDir = "apps/server-ts/src/persistence/migrations/"
const serverFiles = "apps/server-ts/src/"
const startsWithCall = "CallExpression[callee.property.name='startsWith']"
const sepNode = ":matches(Identifier[name='sep'], MemberExpression[property.name='sep'])"
const DECISION_WORDS =
  "Allow|Ask|Deny|Allow once|Always allow|Always deny|Always ask before|Allowed|Denied|Run commands on your Mac|Read files in|Change files in"
const RETIRED_DECISION_WORDS =
  "/(Never do|Do (this )?without asking|Ask first|Never touch|Use files in|without asking\\?|Arden never does|Arden asks you first|Arden does these|Guidance for Auto review)/"
const ROLE_WORDS = "system|developer|user|interaction|assistant|tool"
const ROLE_WORD = `/^(${ROLE_WORDS})$/`
const SENDER = "/^(from|to)$/"
const INTERACTION_KIND_WORD = "/^(assignment|instruction|completion)$/"
const INTERACTION_OUTCOME_WORD = "/^(needs_attention)$/"

/** @param {string[]} types */
const toldEventSelector = (types) => {
  const literal = `Literal[value=/^(${types.join("|")})$/]`
  return `Property[key.name='type'] > ${literal}, Property[key.name='type'] > TSAsExpression > ${literal}`
}

/** @type {OwnedBehavior[]} */
const ownedBehaviors = [
  {
    selector: [
      `${startsWithCall}[arguments.0.value=/^\\.\\./]`,
      `${startsWithCall} > TemplateLiteral > TemplateElement[value.raw=/^\\.\\./]`,
      `${startsWithCall} > TemplateLiteral:has(> ${sepNode})`,
      `${startsWithCall} > TemplateLiteral:has(> Identifier[name=/(root|home|dir|folder)$/i])`,
      `${startsWithCall} > BinaryExpression[operator='+']:has(> ${sepNode})`,
      `BinaryExpression[operator=/^[!=]==?$/][right.value='..']:matches([left.name=/^rel/i], [left.callee.property.name='relative'], [left.callee.name='relative'])`
    ].join(", "),
    message:
      "Ask isWithin(root, target) from @arden-hq/std/paths whether a path is inside a folder; `startsWith` on a prefix or a `..` misreads siblings and folders named like `..cache`.",
    owners: ["libs/std/src/paths.ts"]
  },
  {
    selector: [
      "MemberExpression[property.name='ARDEN_DIR']",
      "Literal[value='ARDEN_DIR']",
      "Literal[value='.arden']"
    ].join(", "),
    message:
      "Server code takes Arden's data folder from DataRoot.dir (LocalPathServices.dataDir); the CLI resolves it through resolveArdenDir (@arden-hq/std/paths), which expands `~` the same way everywhere.",
    owners: ["libs/std/src/paths.ts"]
  },
  {
    selector: "VariableDeclarator[id.name=/RETRY_DELAYS_MS$/]",
    message:
      "The waits between runs of one outage are the ladders in persistence/automations/retry-ladders.ts (one layer retries, three steps at most), read through ladderStepMs.",
    owners: ["apps/server-ts/src/persistence/automations/retry-ladders.ts"]
  },
  {
    selector: [
      "FunctionDeclaration[id.name=/^(errorMessage|errorText|toError)$/]",
      "VariableDeclarator[id.name=/^(errorMessage|errorText|toError)$/]"
    ].join(", "),
    message: "errorMessage(cause, fallback?) and toError(cause) live in @arden-hq/std/errors.",
    owners: ["libs/std/src/errors.ts"]
  },
  {
    selector: [
      "CallExpression[callee.name='String'][arguments.0.name=/^(cause|defect|error|err)$/]",
      "TemplateLiteral > MemberExpression[property.name='name'][object.name=/^(cause|defect|error|err|at|failure)$/]"
    ].join(", "),
    message:
      "Text a person or the model reads from a caught value is errorMessage(cause) (one message) or failureText(cause, fallback) (redacted, for a stored failure) from @arden-hq/std/errors; never the class name or String(cause). Stored old text is read through inArdenWords.",
    owners: ["libs/std/src/errors.ts"]
  },
  {
    selector: [
      "FunctionDeclaration[id.name=/^(canonical|canonicalJson|sameJson|compareCodePoints|compareCanonicalText)$/]",
      "VariableDeclarator[id.name=/^(canonicalJson|sameJson|compareCodePoints|compareCanonicalText)$/]",
      "CallExpression[callee.object.name='JSON'][callee.property.name='stringify'] > :matches(ArrowFunctionExpression, FunctionExpression):nth-child(2):has(CallExpression[callee.property.name=/^(sort|toSorted)$/])",
      "CallExpression[callee.object.name='JSON'][callee.property.name='stringify'] > CallExpression:nth-child(2):matches([callee.property.name=/^(sort|toSorted)$/], :has(CallExpression[callee.property.name=/^(sort|toSorted)$/]))"
    ].join(", "),
    message:
      "Canonical JSON, JSON equality and code-point order live in @arden-hq/std/json: canonicalJson(value) for a digest or identity, sameJson(a, b) for equality.",
    owners: ["libs/std/src/json.ts"]
  },
  {
    selector: "TemplateElement[value.raw=/\\bstatus\\s+(NOT\\s+)?IN\\s*\\('/i]",
    message:
      "A SQL status list is a named one from persistence/sqlite/status-sets.ts (or taskOpenSql / taskUnfinishedSql in task-status-sql.ts); add the list there instead of spelling the words in the query.",
    owners: [
      "apps/server-ts/src/persistence/sqlite/status-sets.ts",
      "apps/server-ts/src/persistence/sqlite/task-status-sql.ts"
    ],
    exemptDirs: ["apps/server-ts/src/persistence/schema/", migrationsDir]
  },
  {
    selector:
      "LogicalExpression[operator='||']:has(BinaryExpression[right.value='open']):has(BinaryExpression[right.value='deferred'])",
    message:
      "A Task that is not finished (open or postponed) is isTaskUnfinished(status) from @arden-hq/protocol/spaces/work; \"being worked now\" is `status === \"open\"` alone, and SQL uses taskUnfinishedSql / taskOpenSql.",
    owners: ["libs/protocol/src/spaces/work/words.ts"]
  },
  {
    selector: [
      "CallExpression[callee.name=/^(rename|renameSync)$/]",
      "CallExpression[callee.object.name='fs'][callee.property.name=/^(rename|renameSync)$/]"
    ].join(", "),
    message:
      "Replacing a file is writeAtomic / writeAtomicSync (@arden-hq/std/atomic-file); a rename of a folder or an installed app takes an inline disable with its reason.",
    owners: ["libs/std/src/atomic-file.ts"],
    exempt: [
      "apps/server-ts/src/lib/download.ts",
      "apps/server-ts/src/computer/install.ts",
      "apps/server-ts/src/skills/marketplace.ts",
      "apps/server-ts/src/artifacts/conversation.ts",
      "apps/server-ts/src/artifacts/conversation-files.ts",
      "apps/server-ts/src/storage/local-revision.ts",
      "libs/revisions/src/storage/service.ts",
      "libs/revisions/src/storage/files.ts"
    ]
  },
  {
    selector: [
      "CallExpression[callee.property.name='toString'][arguments.0.value='base64url'][callee.object.callee.object.name='Buffer']",
      "CallExpression[callee.object.name='Buffer'][callee.property.name='from'][arguments.1.value='base64url']"
    ].join(", "),
    message:
      "An opaque reference the model hands back is encodeOpaque / decodeOpaque (server lib/opaque-ref.ts): strict, schema-checked, one failure shape.",
    owners: ["apps/server-ts/src/lib/opaque-ref.ts"],
    exempt: [
      "apps/server-ts/src/tools/google-gmail-mime.ts",
      "apps/server-ts/src/tools/google-gmail-attachment.ts",
      "apps/server-ts/src/mcp/vault.ts",
      "libs/headless/src/chatgpt-login.ts"
    ]
  },
  {
    selector:
      "CallExpression[callee.object.name='process'][callee.property.name='kill'][arguments.0.type='UnaryExpression']",
    message:
      "A child's process group is signalled by signalProcessGroup / terminate from @arden-hq/std/process: one fallback where there are no groups and one grace before SIGKILL.",
    owners: ["libs/std/src/process.ts"]
  },
  {
    selector: "TSInterfaceDeclaration[id.name='SseFrame']",
    message:
      "An SSE frame is SseFrame from @arden-hq/protocol, read by decodeSseFrameStream (or the server-event decoders); a stream is framed once.",
    owners: ["libs/protocol/src/transport/contracts.ts"]
  },
  {
    selector: [
      "CallExpression[callee.name='slugify']:has(Property[key.name='fallback'][value.value='task'])",
      "ImportSpecifier[imported.name='taskKey']"
    ].join(", "),
    message:
      "A new Task's key is the Work store's (freeKey in persistence/sqlite/work-capture.ts): create it without `key` and the store files it under the first key free where it lands, never over a live or archived Task.",
    owners: ["apps/server-ts/src/persistence/sqlite/work-capture.ts"],
    exemptDirs: [migrationsDir]
  },
  {
    selector: "CallExpression[callee.name='createHash'][arguments.0.value='sha256']",
    message:
      "A SHA-256 digest is sha256Hex / sha256Base64Url / sha256Bytes / hashFile from @arden-hq/std/hash; only a download that hashes as it streams keeps createHash.",
    owners: ["libs/std/src/hash.ts", "apps/server-ts/src/lib/download.ts"],
    exemptDirs: [migrationsDir]
  },
  {
    selector: [
      `LogicalExpression[operator='||']:has(BinaryExpression[right.value='localhost']):has(BinaryExpression[right.value=/^(127\\.0\\.0\\.1|\\[::1\\]|::1)$/])`,
      `NewExpression[callee.name='Set']:has(Literal[value='localhost']):has(Literal[value=/^(127\\.0\\.0\\.1|\\[::1\\]|::1)$/])`
    ].join(", "),
    message:
      "Ask isLoopbackHost / isSecureServerUrl (@arden-hq/std/url) whether a host is this machine or an address is a secure server; hand-written lists disagree on `::1` and `[::1]`.",
    owners: ["libs/std/src/url.ts"]
  },
  {
    selector:
      "LogicalExpression:has(MemberExpression[property.name='username']):has(MemberExpression[property.name='password'])",
    message:
      "Credentials in a URL are judged by @arden-hq/std/url (serverUrlIssue for an address Arden connects to, publicWebUrl for a page a tool fetches or shows).",
    owners: ["libs/std/src/url.ts"]
  },
  {
    selector: [
      "BinaryExpression[operator=/^[!=]==$/][right.value='allow']:matches([left.name=/[mM]ode$/], [left.property.name=/[mM]ode$/])",
      "SwitchStatement:has(SwitchCase > Literal[value='read_only']):has(SwitchCase > Literal[value='allow'])"
    ].join(", "),
    message:
      "What Never ask or read only makes of a card is decide()'s: ask skipsCards / waivesRequirement / personCard / boundaryReach (execution/decide.ts), not the mode.",
    owners: ["apps/server-ts/src/execution/decide.ts"],
    serverOnly: true
  },
  {
    selector:
      "Identifier[name=/^(modelTurnRunStatusList|isExecutingRunStatus|EXECUTING_RUN_STATUSES)$/]",
    message:
      "Whether a Run, or work it started, may still act is runMayActSql / runMayAct (persistence/sqlite/run-liveness.ts, persistence/runs/liveness.ts): a Run's authority outlives its model turn. The model-turn status set is only for what the turn alone does; add a file here only with that reason.",
    owners: [
      "apps/server-ts/src/persistence/sqlite/status-sets.ts",
      "apps/server-ts/src/persistence/sqlite/execution-budgets.ts",
      "apps/server-ts/src/persistence/sqlite/work-deliveries.ts",
      "apps/server-ts/src/persistence/sqlite/automation-followup.ts",
      "apps/server-ts/src/persistence/sqlite/recovery.ts",
      "apps/server-ts/src/persistence/sqlite/relay.ts"
    ],
    serverOnly: true
  },
  {
    selector: "TemplateElement[value.raw=/'\\$\\.disposition'\\)\\s*=\\s*'disposable'/]",
    message:
      "A disposable Side chat's fork row is disposableForkSql(alias) (persistence/schema/fork-disposition.ts).",
    owners: ["apps/server-ts/src/persistence/schema/fork-disposition.ts"],
    exempt: ["apps/server-ts/src/persistence/schema/decision-visibility-released.ts"],
    serverOnly: true
  },
  {
    pattern: [
      String.raw`\bRECURSIVE\s+[a-z0-9_]+\b[\s\S]*\bparent_(?:session|run)_id\b`,
      String.raw`\b(?<cte>[a-z0-9_]+)\s*(?:\([a-z0-9_,\s]*\)\s*)?AS\s*\((?=[\s\S]*\bUNION\b[\s\S]*\b\k<cte>\b)(?=[\s\S]*\bUNION\b[\s\S]*\bparent_(?:session|run)_id\b)`
    ].join("|"),
    message:
      "Walk the session or run tree with sessionDescendants / sessionAncestors / runDescendants / runAncestors (persistence/sqlite/tree-walk.ts): pass the start rows as `from` and the links to follow as `where`.",
    owners: ["apps/server-ts/src/persistence/sqlite/tree-walk.ts"],
    exempt: [
      "apps/server-ts/src/persistence/schema/decision-visibility-released.ts",
      "apps/server-ts/src/persistence/schema/transitions.ts"
    ],
    exemptDirs: [migrationsDir],
    serverOnly: true
  },
  {
    selector: toldEventSelector([
      "entity_changed",
      "work_changed",
      "task_visibility_changed",
      "task_proposal_changed",
      "session_updated",
      "automation_changed"
    ]),
    message:
      "A row's change is told at commit by the tell registry (persistence/sqlite/tells): change the data, and register a new table in tells/tables.ts; do not build this event at the write site.",
    owners: ["apps/server-ts/src/persistence/sqlite/tells/tell.ts"],
    serverOnly: true
  },
  {
    selector: toldEventSelector(["focus_choice_changed"]),
    message:
      "Focus choice changes live on run_questions.focus_choice_json and are announced directly by persistence/sqlite/focus-choices.ts.",
    owners: ["apps/server-ts/src/persistence/sqlite/focus-choices.ts"],
    serverOnly: true
  },
  {
    selector: toldEventSelector(["approval_resolved", "connection_resolved"]),
    message:
      "A card's close is told by the commit-time ask check (persistence/sqlite/shown-asks.ts); do not build it at the write site.",
    owners: ["apps/server-ts/src/persistence/sqlite/shown-asks.ts"],
    serverOnly: true
  },
  {
    selector: `${toldEventSelector(["decision_route_changed"])}, CallExpression[callee.name='journalDecisionRouteChange']`,
    message:
      "A card's routes are journaled at commit by the ask check (persistence/sqlite/shown-asks.ts), from pending_decision_visibility; do not journal them at the write site.",
    owners: [
      "apps/server-ts/src/persistence/sqlite/shown-asks.ts",
      "apps/server-ts/src/persistence/sqlite/decision-route-journal.ts"
    ],
    serverOnly: true
  },
  {
    pattern: String.raw`\bDELETE\s+FROM\s+["\x60]?sessions["\x60]?(?![a-z0-9_])`,
    message:
      "Delete a session with deleteSessionTree (persistence/sqlite/session-tree-deletion.ts): it takes the agents and Side chats that go with it and refuses while any of them has active work.",
    owners: ["apps/server-ts/src/persistence/sqlite/session-tree-deletion.ts"]
  },
  {
    selector: [
      `Literal[value=/^(${DECISION_WORDS})$/]`,
      `TemplateElement[value.raw=/^(${DECISION_WORDS}) /]`,
      `JSXText[value=/^\\s*(${DECISION_WORDS})\\s*$/]`,
      `Literal[value=${RETIRED_DECISION_WORDS}]`,
      `TemplateElement[value.raw=${RETIRED_DECISION_WORDS}]`,
      `JSXText[value=${RETIRED_DECISION_WORDS}]`
    ].join(", "),
    message:
      "Permission decisions read Allow / Ask / Deny (Allow once, Always allow, Allowed, Denied): take them, and a rule's action sentence, from DECISION_WORD, RULE_DECISION_WORD, RULE_ACTION and PATH_ACTION in @arden-hq/protocol/permissions.",
    owners: ["libs/protocol/src/permissions/words.ts"],
    exemptDirs: [migrationsDir]
  },
  {
    pattern: String.raw`^(async-result|tool-media):`,
    message:
      "A tool result is a tool message: a background call's result is the tool message after its receipt (async_tool_launch), and media is the result's model_content. An id never says what a message is.",
    owners: [],
    exemptDirs: [migrationsDir]
  },
  {
    selector: "Identifier[name='is_meta'], Literal[value='is_meta'], Literal[value=/\\$\\.is_meta/]",
    message:
      "Who wrote a message is its role: `user` is the person, `interaction` is anyone else (its `from.source` says who). There is no meta flag.",
    owners: [],
    exemptDirs: [migrationsDir]
  },
  {
    selector: [
      `BinaryExpression[operator=/^[!=]==$/][left.property.name='role'] > Literal.right[value=${ROLE_WORD}]`,
      `BinaryExpression[operator=/^[!=]==$/][right.property.name='role'] > Literal.left[value=${ROLE_WORD}]`,
      `SwitchStatement[discriminant.property.name='role'] SwitchCase > Literal.test[value=${ROLE_WORD}]`,
      `BinaryExpression[operator=/^[!=]==$/][left.property.name='source']:matches([left.object.name=${SENDER}], [left.object.property.name=${SENDER}]) > Literal.right`,
      `SwitchStatement[discriminant.property.name='source']:matches([discriminant.object.name=${SENDER}], [discriminant.object.property.name=${SENDER}]) SwitchCase > Literal.test`,
      `Property[key.name=${SENDER}] > ObjectExpression > Property[key.name='source'] > Literal.value`,
      `ObjectExpression:has(Property[key.name='from'] > ObjectExpression > Property[key.name='source']) > Property[key.name=/^(kind|outcome)$/] > Literal.value`,
      `BinaryExpression[operator=/^[!=]==$/][left.property.name='kind'] > Literal.right[value=${INTERACTION_KIND_WORD}]`,
      `BinaryExpression[operator=/^[!=]==$/][left.property.name='outcome'] > Literal.right[value=${INTERACTION_OUTCOME_WORD}]`,
      `Property[key.name='role'] > Literal.value[value=${ROLE_WORD}]`,
      `TSPropertySignature[key.name='role'] TSLiteralType > Literal[value=${ROLE_WORD}]`
    ].join(", "),
    message:
      "Roles, interaction sources, kinds and outcomes are named constants: use ROLE, INTERACTION_SOURCE, INTERACTION_KIND and INTERACTION_OUTCOME from @arden-hq/std/message-vocabulary.",
    owners: ["libs/std/src/message-vocabulary.ts"],
    exemptDirs: [migrationsDir]
  },
  {
    pattern: String.raw`role'?\)?\s*(=|<>|!=|(not\s+)?in\s*\()\s*'(${ROLE_WORDS})'`,
    message:
      "SQL reads a message role through ROLE from @arden-hq/std/message-vocabulary: interpolate the constant, never write the role.",
    owners: ["libs/std/src/message-vocabulary.ts"],
    exemptDirs: [migrationsDir]
  }
]

/** @param {OwnedBehavior} behavior @param {string} file */
const appliesTo = (behavior, file) =>
  !behavior.owners.includes(file) &&
  !(behavior.exempt?.includes(file) ?? false) &&
  !(behavior.exemptDirs?.some((dir) => file.startsWith(dir)) ?? false) &&
  !(behavior.serverOnly === true && !file.startsWith(serverFiles))

export const exemptDirs = [
  ...new Set(ownedBehaviors.flatMap((behavior) => behavior.exemptDirs ?? []))
].filter((dir) => dir !== migrationsDir)

export const ownerFiles = [
  ...new Set(ownedBehaviors.flatMap((behavior) => [...behavior.owners, ...(behavior.exempt ?? [])]))
]

/** @param {"workspace" | "server" | "frozen" | string} scope */
export const ownedBans = (scope) => ({
  "arden/restricted-owner": [
    "error",
    ...ownedBehaviors
      .filter((behavior) => {
        if (behavior.serverOnly === true && scope !== "server") return appliesTo(behavior, scope)
        if (scope === "workspace" || scope === "server") return true
        if (scope === "frozen") return appliesTo(behavior, `${migrationsDir}file.ts`)
        if (scope.endsWith("/")) return appliesTo(behavior, `${scope}file.ts`)
        return appliesTo(behavior, scope)
      })
      .map(({ selector, pattern, message }) =>
        pattern === undefined ? { selector, message } : { pattern, message }
      )
  ]
})
