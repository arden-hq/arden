import { test } from "node:test"
import assert from "node:assert/strict"
import { createServer } from "node:http"
import { spawn } from "node:child_process"
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const root = resolve(import.meta.dirname, "../..")
const modes = [
  "plain",
  "restricted",
  "memory",
  "wiki",
  "tool",
  "worker-scope",
  "decline",
  "restart",
  "budget",
  "compaction",
  "timeout"
]
for (const mode of modes)
  test(`real candidate: ${mode}`, { timeout: mode === "timeout" ? 120000 : 60000 }, async () => {
    const withHistory = mode === "memory"
    const withWiki = mode === "wiki"
    const directory = await mkdtemp(join(tmpdir(), "arden-benchmark-"))
    const requests = []
    const upstream = createServer(async (req, res) => {
      let body = ""
      for await (const chunk of req) body += chunk
      const request = JSON.parse(body)
      requests.push(request)
      if (mode === "timeout") return
      const offered = (name) => request.tools?.some((tool) => tool.name === name)
      const outputs = request.input.filter((item) => item.type === "function_call_output")
      let call
      if (mode === "worker-scope" && requests.length === 1)
        call = {
          name: "code_mode",
          input: {
            code: `
              if (!arden.files.write || !arden.shell.run) throw new Error("Missing parent tools")
              return await agent("Read a sample file", { mode: "research", required_tools: ["file_read"] })
            `
          }
        }
      if (mode === "worker-scope" && offered("claim_record") && outputs.length === 0)
        call = {
          name: "code_mode",
          input: {
            code: `
              const path = ${JSON.stringify(sample)}
              const file = await arden.files.read({ path, line_numbers: false })
              if ("write" in arden.files || ("shell" in arden && "run" in arden.shell))
                throw new Error("Worker can see parent tools")
              const denied = (name, args) => tools.call(name, args).then(
                () => false, error => error.message === name + " is not available in this chat"
                  || error.message.startsWith("Unknown tool " + name + ".")
              )
              const write = await denied("file_write", { path, content: "changed" })
              const shell = await denied("exec_command", {
                cmd: "printf changed > sample.txt", access: "sandbox", workdir: ${JSON.stringify(join(directory, "workspace"))}
              })
              return { text: file.data.text, writeDenied: write, shellDenied: shell }
            `
          }
        }
      if (mode === "tool" && outputs.length === 0 && offered("exec_command"))
        call = {
          name: "exec_command",
          input: {
            cmd: "printf verified > benchmark-tool.txt",
            access: "sandbox",
            workdir: join(directory, "workspace")
          }
        }
      if (mode === "decline" && outputs.length === 0 && offered("code_mode"))
        call = {
          name: "code_mode",
          input: { code: 'return await tools.space_create({ name: "Fixture" })' }
        }
      if (mode === "decline" && outputs.length === 1 && offered("run_action"))
        call = {
          name: "run_action",
          input: {
            action: "space_archive",
            input: { space_ref: /"space_ref":\s*"([^"]+)"/.exec(outputs[0].output)?.[1] ?? "" }
          }
        }
      if (call) {
        res.writeHead(200, { "content-type": "text/event-stream" })
        const item = {
          id: `fc-fixture-${outputs.length}`,
          type: "function_call",
          call_id: `fixture-call-${outputs.length}`,
          name: call.name,
          arguments: JSON.stringify(call.input),
          status: "completed"
        }
        for (const event of [
          { type: "response.output_item.added", output_index: 0, item: { ...item, arguments: "" } },
          {
            type: "response.function_call_arguments.delta",
            output_index: 0,
            delta: item.arguments
          },
          { type: "response.output_item.done", output_index: 0, item },
          {
            type: "response.completed",
            response: {
              id: "fixture-response",
              status: "completed",
              output: [item],
              usage: { input_tokens: 7, output_tokens: 2, total_tokens: 9 }
            }
          }
        ])
          res.write(`data: ${JSON.stringify(event)}\n\n`)
        res.end()
        return
      }
      res.writeHead(200, { "content-type": "text/event-stream" })
      const item = {
        id: "fixture-message",
        type: "message",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text: "fixture-ok", annotations: [] }]
      }
      for (const event of [
        { type: "response.output_item.added", output_index: 0, item: { ...item, content: [] } },
        { type: "response.output_text.delta", output_index: 0, delta: "fixture-ok" },
        { type: "response.output_item.done", output_index: 0, item },
        {
          type: "response.completed",
          response: {
            id: "fixture-response",
            status: "completed",
            output: [item],
            usage: {
              input_tokens: mode === "compaction" ? 30000 : 7,
              output_tokens: 2,
              total_tokens: 9
            }
          }
        }
      ])
        res.write(`data: ${JSON.stringify(event)}\n\n`)
      res.end()
    })
    await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve))
    const profile = {
      name: "fixture",
      baseUrl: `http://127.0.0.1:${upstream.address().port}`,
      apiKeyEnv: "BENCH_FIXTURE_KEY",
      model: "fixture",
      reasoningEffort: null,
      contextLimit: 32000,
      timeoutMs: 40000,
      maxModelRequests: mode === "budget" ? 1 : 30,
      ...(mode === "decline"
        ? { blockedTools: { sources: [], tools: [] } }
        : {
            tools:
              {
                restricted: ["exec_command", "skill"],
                tool: ["spawn_agent", "exec_command"],
                "worker-scope": [
                  "spawn_agent",
                  "file_read",
                  "file_write",
                  "exec_command",
                  "code_mode"
                ],
                wiki: ["wiki_search", "wiki_read_page", "wiki_list_pages"]
              }[mode] ?? []
          }),
      memory: withHistory || withWiki
    }
    await mkdir(join(directory, "workspace"))
    const sample = join(directory, "workspace/sample.txt")
    if (mode === "worker-scope") await writeFile(sample, "read-proof")
    if (withWiki) {
      await mkdir(join(directory, "seed-wiki/projects"), { recursive: true })
      await writeFile(
        join(directory, "seed-wiki/me.md"),
        "---\npage_id: me-core-id\ntitle: Core Profile\naliases: []\nlifecycle: active\n---\n\nAlways prefer concise technical summaries.\n"
      )
      await writeFile(
        join(directory, "seed-wiki/projects/README.md"),
        "# Projects\n\nActive engineering projects.\n"
      )
      await writeFile(
        join(directory, "seed-wiki/projects/zephyr.md"),
        "# Zephyr\n\nProject Zephyr uses port 7419 for its local status server.\n"
      )
    }
    let prompts
    if (mode === "compaction") {
      prompts = Array.from({ length: 8 }, (_, index) => `Turn ${index}: reply fixture-ok`)
    } else if (withWiki) {
      prompts = ["What port does project Zephyr use? Reply fixture-ok"]
    } else {
      prompts = [
        "Reply fixture-ok",
        ...(["restart", "budget"].includes(mode) ? ["Reply again"] : [])
      ]
    }
    await writeFile(join(directory, "profile.json"), JSON.stringify(profile))
    await writeFile(
      join(directory, "job.json"),
      JSON.stringify({
        id: "smoke",
        workspace: join(directory, "workspace"),
        output: join(directory, "output"),
        prompts,
        ...(mode === "restart" ? { restartAfter: [0] } : {}),
        ...(withWiki ? { wiki: join(directory, "seed-wiki") } : {}),
        ...(withHistory
          ? {
              history: [
                {
                  id: "past",
                  date: "2025-01-02T12:00:00Z",
                  messages: [
                    { role: "user", content: "My project is Alpha." },
                    { role: "assistant", content: "Understood." }
                  ]
                }
              ]
            }
          : {})
      })
    )
    const run = () =>
      new Promise((resolve, reject) => {
        const child = spawn(
          process.execPath,
          [
            "benchmarks/candidate.mjs",
            join(directory, "profile.json"),
            join(directory, "job.json")
          ],
          {
            cwd: root,
            env: {
              ...process.env,
              ARDEN_DIR: join(directory, "state"),
              BENCH_FIXTURE_KEY: "fixture-not-a-secret"
            }
          }
        )
        let log = ""
        child.stdout.on("data", (data) => {
          log += data
        })
        child.stderr.on("data", (data) => {
          log += data
        })
        child.once("error", reject)
        child.once("exit", (code) => resolve({ code, log }))
      })
    try {
      const result = await run()
      if (mode === "budget" || mode === "timeout") {
        assert.equal(result.code, 1, result.log)
        assert.equal(
          JSON.parse(await readFile(join(directory, "output/result.json"), "utf8")).status,
          "error"
        )
        if (mode === "budget") {
          assert.ok(requests.length <= 1)
          assert.equal(
            JSON.parse(await readFile(join(directory, "output/usage.json"), "utf8"))
              .budgetExhausted,
            true
          )
        }
        assert.ok(await readFile(join(directory, "output/session.json"), "utf8"))
        return
      }
      assert.equal(result.code, 0, result.log)
      if (mode === "worker-scope") {
        const research = requests.filter((req) =>
          req.tools.some((tool) => tool.name === "claim_record")
        )
        assert.ok(!research.includes(requests[0]))
        assert.ok(research.length > 0)
        for (const { tools } of research) {
          const names = new Set(tools.map((tool) => tool.name))
          assert.ok(names.has("code_mode"))
          for (const hidden of ["file_write", "exec_command"])
            assert.ok(!names.has(hidden), `${hidden} was offered to a read-only worker`)
        }
        const output = research.at(-1).input.find((item) => item.type === "function_call_output")
        const payload = output.output.replace(`[call id: ${output.call_id}]\n`, "")
        assert.deepEqual(JSON.parse(payload), {
          text: "read-proof",
          writeDenied: true,
          shellDenied: true
        })
        assert.equal(await readFile(sample, "utf8"), "read-proof")
      }
      if (mode === "tool") {
        const observed = await readFile(
          join(directory, "workspace/benchmark-tool.txt"),
          "utf8"
        ).catch(() => null)
        assert.equal(
          observed,
          "verified",
          JSON.stringify(
            requests.map((request) => ({
              tools: request.tools?.map((tool) => tool.name),
              outputs: request.input?.filter((item) => item.type === "function_call_output")
            }))
          )
        )
      }
      if (mode === "tool") {
        const names = new Set(
          requests.flatMap((request) => request.tools ?? []).map((tool) => tool.name)
        )
        for (const hidden of ["file_write", "web_search", "email_send"])
          assert.ok(!names.has(hidden), `${hidden} was offered`)
      }
      if (mode === "decline") {
        const declined = JSON.parse(
          await readFile(join(directory, "output/declined-requests.json"), "utf8")
        )
        const answers = requests
          .at(-1)
          ?.input.filter((item) => item.type === "function_call_output")
        assert.equal(declined.length, 1, JSON.stringify(answers))
        assert.equal(declined[0].name, "space_archive")
        assert.equal(declined[0].approved, false)
      }
      if (mode === "restart") {
        assert.ok(await readFile(join(directory, "output/restart-0.json"), "utf8"))
        assert.ok(requests.some((request) => JSON.stringify(request.input).includes("fixture-ok")))
      }
      const saved = JSON.parse(await readFile(join(directory, "output/result.json"), "utf8"))
      assert.equal(saved.text, "fixture-ok")
      if (mode === "compaction")
        assert.ok(
          (await readFile(join(directory, "output/session.json"), "utf8")).includes(
            "session_handoff"
          ),
          "Native compaction receipt missing"
        )
      if (withHistory)
        assert.ok(
          JSON.parse(await readFile(join(directory, "output/memory-capture.json"), "utf8")).every(
            (run) => run.status === "completed"
          )
        )
      const settings = JSON.parse(await readFile(join(directory, "output/settings.json"), "utf8"))
      assert.equal(settings.memory, withHistory || withWiki)
      const serializedRequests = JSON.stringify(requests)
      if (mode === "restricted") {
        assert.equal(requests.length, 1)
        const first = requests[0]
        const shell = first.tools.find((tool) => tool.name === "exec_command")
        assert.ok(shell?.parameters.properties.read_output)
        assert.ok(!("tty" in shell.parameters.properties))
        assert.ok(serializedRequests.includes("github"))
        assert.ok(serializedRequests.includes("Trust boundary"))
        for (const absent of [
          "write_stdin",
          "file_read",
          "file_write",
          "artifact_export",
          "wiki_read_page",
          "memory-dream",
          "computer-use",
          "fan-out",
          "inline-components",
          "run_inspect",
          "spawn_agent",
          "<bubble"
        ]) {
          assert.ok(!serializedRequests.includes(absent), `Restricted request mentioned ${absent}`)
        }
      }
      assert.equal(serializedRequests.includes("My project is Alpha."), withHistory)
      if (withWiki) {
        assert.ok(serializedRequests.includes("Core Memory"), "Core Memory missing from request")
        assert.ok(
          serializedRequests.includes("Always prefer concise technical summaries."),
          "Seeded me.md missing from Core Memory"
        )
        assert.ok(serializedRequests.includes("Memory Index"), "Memory Index missing from request")
        assert.ok(
          serializedRequests.includes("projects/zephyr.md"),
          "Seeded projects/zephyr.md missing from Memory Index"
        )
      }
      assert.ok(requests.length > 0)
      assert.ok(
        requests.some((request) => JSON.stringify(request.input).includes("Your working folder is"))
      )
      assert.ok(requests.every((request) => request.model === "fixture"))
      assert.ok(
        (await readFile(join(directory, "output/session.json"), "utf8")).includes("fixture-ok")
      )
      assert.equal((await run()).code, 1)
    } finally {
      upstream.closeAllConnections()
      await new Promise((resolve) => upstream.close(resolve))
      await rm(directory, { recursive: true, force: true })
    }
  })
