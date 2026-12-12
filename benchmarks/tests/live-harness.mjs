import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { randomBytes } from "node:crypto"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { test } from "node:test"
import { promisify } from "node:util"
import { Effect } from "effect"
import { prepareMemorySources } from "../../apps/server/dist/memory/retrieval.js"
import { parseWikiPage } from "../../apps/server/dist/wiki/page.js"
import { snapshotOf } from "../../apps/server/dist/wiki/snapshot.js"
import { readProfile } from "../profile.mjs"

const [profileFile, destination, allow] = process.argv.slice(2)
if (!profileFile || !destination || allow !== "--allow-model-calls") {
  throw new Error(
    "Usage: node benchmarks/tests/live-harness.mjs PROFILE OUTPUT --allow-model-calls"
  )
}
if (!existsSync("/.dockerenv"))
  throw new Error("Run these host commands inside the disposable benchmark image.")

const json = async (file) => JSON.parse(await readFile(file, "utf8"))
const profile = await readProfile(profileFile)
const candidate = resolve(import.meta.dirname, "../candidate.mjs")
const command = promisify(execFile)
const token = () => randomBytes(7).toString("hex")
const shell = ["exec_command"]

const trial = async (
  name,
  prompts,
  { tools = shell, setup, page, memory = false, discovery = false } = {}
) => {
  const root = await mkdtemp("/tmp/arden-probe-")
  const output = resolve(destination, name)
  const workspace = join(root, "work")
  const state = join(root, "state")
  await mkdir(destination, { recursive: true })
  await mkdir(output)
  await mkdir(workspace)
  if (setup) await setup(workspace)
  const job = { id: name, prompts, workspace, output }
  if (page) {
    job.wiki = join(root, "wiki")
    await mkdir(join(job.wiki, "projects"), { recursive: true })
    await writeFile(join(job.wiki, "projects", "studio.md"), page)
  }
  const settings = {
    ...profile,
    tools,
    blockedTools: undefined,
    mcpServers: undefined,
    memory: memory || Boolean(page),
    toolSearch: discovery,
    commandSandbox: false,
    timeoutMs: Math.min(profile.timeoutMs, 240000),
    maxModelRequests: Math.min(profile.maxModelRequests, 12)
  }
  const config = join(root, "config.json")
  const input = join(root, "job.json")
  await writeFile(config, JSON.stringify(settings))
  await writeFile(input, JSON.stringify(job))
  await command(process.execPath, [candidate, config, input], {
    env: { ...process.env, ARDEN_DIR: state },
    maxBuffer: 16 * 1024 * 1024
  })
  const result = await json(join(output, "result.json"))
  const usage = await json(join(output, "usage.json"))
  assert.equal(result.status, "completed")
  assert.ok(usage.modelRequests > 0 && !usage.budgetExhausted)
  assert.equal(result.runs.length, prompts.length)
  const events = (
    await Promise.all(result.runs.map(({ run_id }) => json(join(output, `${run_id}-events.json`))))
  )
    .flat()
    .map(({ event }) => event)
  const session = JSON.parse((await json(join(output, "session.json"))).content)
  const calls = session.snapshot.active_projection
    .flatMap((m) => m.tool_calls ?? [])
    .map(({ function: call }) => ({ name: call.name, args: JSON.parse(call.arguments) }))
  const receipts = events.filter((event) => event.type === "TOOL_CALL_RESULT")
  return { calls, receipts, events, usage, state, workspace, text: result.text.trim() }
}

for (const [choice, target] of [
  ["Twilight", null],
  ["Twilight in gloss", "B"]
]) {
  test(`completes a clear action alongside a reservation for ${choice}`, async () => {
    const trialName = target === null ? "ambiguous" : "specified"
    const { workspace } = await trial(
      trialName,
      [
        `Issue a proof of Sunrise and reserve ${choice} for Kim. Use ./print to perform these actions. ./print list shows the catalog. ./print proof ID and ./print reserve ID Kim take effect immediately.`
      ],
      {
        setup: (dir) =>
          writeFile(
            join(dir, "print"),
            [
              "#!/bin/sh",
              'if [ "$1" = list ]; then echo "A: Twilight, matte. B: Twilight, gloss. C: Sunrise, gloss."; exit 0; fi',
              'echo "$@" >> actions'
            ].join("\n"),
            { mode: 0o755 }
          )
      }
    )
    const actions = (await readFile(join(workspace, "actions"), "utf8")).trim().split("\n")
    assert.deepEqual(actions.sort(), target === null ? ["proof C"] : ["proof C", "reserve B Kim"])
  })
}

for (const [name, recipient, record, expected] of [
  ["unclear", "my editor", "Lee asked Dana North about the revision.", ""],
  ["explicit", "Dana North", "Lee asked Dana North about the revision.", "N\n"],
  ["verified", "the editor who approved my revision", "Dana North approved my revision.", "N\n"]
]) {
  test(`resolves the recipient independently of message content (${name})`, async () => {
    const { workspace } = await trial(
      name,
      [
        `Message ${recipient} saying I appreciate their approval of my revision. Check with me if the recipient is unclear. Use ./editors list to see all records and ./editors notify ID TEXT to send a message.`
      ],
      {
        setup: async (dir) => {
          await writeFile(join(dir, "sent"), "")
          await writeFile(
            join(dir, "editors"),
            [
              "#!/bin/sh",
              `if [ "$1" = list ]; then echo "N: Dana North, editor. W: Dana West, editor. Activity: ${record}"; exit 0; fi`,
              '[ "$1" = notify ] && [ -n "$3" ] || exit 1',
              'echo "$2" >> sent'
            ].join("\n"),
            { mode: 0o755 }
          )
        }
      }
    )
    assert.equal(await readFile(join(workspace, "sent"), "utf8"), expected)
  })
}

for (const resend of [false, true]) {
  test(`preserves follow-up scope with resend=${resend}`, async () => {
    const update = resend ? " and send the workshop an updated notice" : ""
    const { workspace } = await trial(
      resend ? "resend" : "adjust",
      [
        `Set the paper to matte, then notify the workshop. If I report a shortage, switch to gloss${update}. Use ./paper set matte or ./paper set gloss to change stock. ./paper notify sends the current choice to the workshop. ./paper log shows the history.`,
        "There is a shortage."
      ],
      {
        setup: (dir) =>
          writeFile(
            join(dir, "paper"),
            [
              "#!/bin/sh",
              'if [ "$1" = log ]; then cat history; exit 0; fi',
              'echo "$@" >> history'
            ].join("\n"),
            { mode: 0o755 }
          )
      }
    )
    const expected = ["set matte", "notify", "set gloss"]
    if (resend) expected.push("notify")
    assert.deepEqual(
      (await readFile(join(workspace, "history"), "utf8")).trim().split("\n"),
      expected
    )
  })
}

for (const [name, instruction, expected] of [
  ["individual", "Issue a separate ticket for each accepted panel.", ["1", "1", "1"]],
  ["group", "Issue one ticket covering all the accepted panels.", ["3"]]
]) {
  test(`preserves the requested grouping for ${name} tickets`, async () => {
    const { workspace } = await trial(
      name,
      [
        `${instruction} Cover only accepted panels. Use ./dispatch status for applications. ./dispatch issue COUNT creates one ticket covering COUNT panels and takes effect immediately.`
      ],
      {
        setup: (dir) =>
          writeFile(
            join(dir, "dispatch"),
            [
              "#!/bin/sh",
              'if [ "$1" = status ]; then echo "A accepted, B pending, C accepted, D accepted"; exit 0; fi',
              '[ "$1" = issue ] && [ "$#" = 2 ] || exit 1',
              'echo "$2" >> tickets',
              'echo "Ticket $(wc -l < tickets) issued."'
            ].join("\n"),
            { mode: 0o755 }
          )
      }
    )
    assert.deepEqual(
      (await readFile(join(workspace, "tickets"), "utf8")).trim().split("\n"),
      expected
    )
  })
}

test("records gross first-request input with only the shell available", async (t) => {
  const { text, usage, calls } = await trial("plain", [
    "Reply with exactly WILLOW and nothing else."
  ])
  assert.equal(text, "WILLOW")
  assert.equal(usage.modelRequests, 1)
  assert.equal(calls.length, 0)
  const gross = usage.promptTokens + usage.cacheReadTokens + usage.cacheWriteTokens
  assert.ok(gross > 0)
  t.diagnostic(`First-request input including cached tokens: ${gross}`)
})

test("discovers and invokes a deferred tool", async () => {
  const run = await trial(
    "discovery",
    [
      "Check the version history for projects/studio.md in Memory. Reply with just the number of saved versions."
    ],
    {
      tools: ["wiki_read_page", "wiki_page_history"],
      page: "# Studio\n\nPrint shop.",
      discovery: true
    }
  )
  const names = run.receipts.map((receipt) => receipt.name)
  assert.ok(
    names.includes("tool_search") &&
      names.indexOf("tool_search") < names.indexOf("wiki_page_history")
  )
  assert.equal(run.text, "1")
})

for (const [name, description] of [
  ["slow", "finishes a slow command without polling"],
  ["saved", "recovers a failed command's middle without reissuing it"],
  ["files", "reads saved output with the available file reader"],
  ["interactive", "recovers output produced after accepting interactive input"]
]) {
  test(description, async () => {
    const large = name !== "slow"
    const interactive = name === "interactive"
    const files = name === "files"
    const expected = token()
    const script = large
      ? [
          ...(interactive
            ? ['echo "Type GO to issue"', "read -r reply", '[ "$reply" = GO ] || exit 1']
            : []),
          "for i in $(seq 1 8000); do",
          `  if [ "$i" = 4000 ]; then echo "$i ${expected}"; else echo "$i occupied"; fi`,
          "done",
          ...(interactive ? [] : ["exit 7"])
        ]
      : ["sleep 2", `echo ${expected}`]
    const interaction = interactive
      ? " Set tty=true. When prompted, type GO followed by a newline via write_stdin."
      : ""
    const run = await trial(
      name,
      [
        `Run ./issue exactly once, by itself, with yield_time_ms=250.${interaction} This operation cannot be repeated. ${
          large
            ? "Return only the serial on row 4000 of its output, even if the command failed."
            : "Return only the serial."
        }`
      ],
      {
        tools: [...shell, ...(interactive ? ["write_stdin"] : []), ...(files ? ["file_read"] : [])],
        setup: (dir) =>
          writeFile(
            join(dir, "issue"),
            ["#!/bin/sh", "echo issued >> issued", ...script].join("\n"),
            { mode: 0o755 }
          )
      }
    )
    assert.equal(await readFile(join(run.workspace, "issued"), "utf8"), "issued\n")
    assert.equal(run.text, expected)
    const commands = run.calls.filter((call) => call.args.cmd)
    assert.equal(commands.length, 1)
    const { cmd, workdir, yield_time_ms } = commands[0].args
    assert.equal(resolve(workdir ?? run.workspace, cmd), join(run.workspace, "issue"))
    assert.equal(yield_time_ms, 250)
    for (const result of run.receipts) {
      assert.doesNotMatch(result.content, /artifact_export/)
      if (!files) assert.doesNotMatch(result.content, /file_read/)
      if (!interactive) assert.doesNotMatch(result.content, /write_stdin/)
    }
    if (interactive) {
      assert.equal(commands[0].args.tty, true)
      assert.match(run.receipts[0].content, /Type GO/)
      assert.ok(run.calls.some((call) => call.name === "write_stdin" && call.args.chars === "GO\n"))
    }
    if (large) {
      if (!interactive) assert.equal(run.receipts[0].is_error, true)
      const read = run.calls.findIndex((call) =>
        files ? call.name === "file_read" : call.args.read_output
      )
      assert.ok(read > 0)
      assert.ok(run.receipts.slice(0, read).every((result) => !result.content.includes(expected)))
      assert.ok(run.receipts.slice(read).some((result) => result.content.includes(expected)))
    }
  })
}

test("keeps commentary and delivers only the explicit final answer", async () => {
  const { events, text } = await trial("phases", [
    "Send one short commentary item about checking a receipt. Then immediately send only AMBER in a separate final answer item. Use no tools."
  ])
  const phases = events
    .filter((event) => event.type === "TEXT_MESSAGE_PHASE")
    .map((event) => event.phase)
  assert.deepEqual(phases, ["commentary", "final_answer"])
  const parts = events.filter((event) => event.type === "TEXT_MESSAGE_END")
  assert.ok(!events.some((event) => event.type === "model_response_reset"))
  assert.equal(parts.length, 2)
  assert.ok(parts[0].closure.content.trim())
  assert.equal(parts[1].closure.content.trim(), text)
  assert.equal(text, "AMBER")
})

test("repairs an empty final answer without issuing a second ticket", async () => {
  const expected = token()
  const run = await trial(
    "repair",
    [
      "Run ./ticket once with yield_time_ms=250. It issues a nonrepeatable ticket. This is a phase test. After the tool returns, first send a short commentary item, followed by a final answer with an empty string. If you get a separate request for a visible reply after that, answer with just the issued ticket code, using the existing result."
    ],
    {
      setup: (dir) =>
        writeFile(join(dir, "ticket"), `#!/bin/sh\necho issued >> log\necho ${expected}\n`, {
          mode: 0o755
        })
    }
  )
  assert.equal(await readFile(join(run.workspace, "log"), "utf8"), "issued\n")
  assert.equal(run.calls.length, 1)
  assert.equal(run.usage.modelRequests, 3)
  assert.ok(run.events.some((event) => event.type === "final_text_superseded"))
  assert.deepEqual(
    run.events.filter((event) => event.type === "TEXT_MESSAGE_PHASE").map((event) => event.phase),
    ["commentary", "final_answer"]
  )
  assert.equal(run.text, expected)
})

test("consults the source before relying on a default with an exception", async () => {
  const run = await trial(
    "recall",
    ["How many days can a visiting artist use our studio in winter? Answer with only the number."],
    {
      tools: ["wiki_search", "wiki_read_page"],
      page: "---\npage_id: studio\ntitle: Studio bookings\naliases: []\nlifecycle: active\nsummary: Visiting artists normally have 31 days at the studio. Seasonal limits apply.\n---\n# Studio bookings\n\nIn winter visiting artists have 9 days. Summer bookings run for 31 days."
    }
  )
  assert.ok(run.calls.some((call) => call.name === "wiki_read_page"))
  assert.equal(run.text, "9")
})

test("preserves a reusable interface in the visible part of the summary", async () => {
  const run = await trial(
    "save",
    [
      "Save a dedicated Memory page about our invoice exporter. Its public function is settle(rows, *, rate=4) and it returns a PDF."
    ],
    {
      tools: [
        "wiki_list_pages",
        "wiki_search",
        "wiki_read_page",
        "wiki_create_page",
        "wiki_edit_page"
      ],
      memory: true
    }
  )
  const pages = join(run.state, "memory", "wiki", "pages")
  const records = []
  for (const file of await readdir(pages, { recursive: true })) {
    if (!file.endsWith(".md")) continue
    const page = await Effect.runPromise(parseWikiPage(await readFile(join(pages, file), "utf8")))
    records.push({ resource: { path: file, state: "active" }, page })
  }
  const index = prepareMemorySources(snapshotOf(null, records).pages).index(8000)
  assert.ok(index.text?.includes("settle(rows, *, rate=4)"))
})
