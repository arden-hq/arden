import { RUN_START_TAG } from "../../../../tooling/engine-values.mjs";

const endpointAt = (modelUrl) => ({
  id: "local-chat",
  service: "custom",
  baseUrl: `${modelUrl}/v1`,
  auth: { kind: "none" },
  models: [{ id: "local-chat", window: 32768, outputCap: null, reasoningEfforts: [], compat: {} }],
  skipped: [],
  health: { state: "works" }
});

const MCP_SERVER = {
  name: "notes-server",
  presetId: null,
  enabled: false,
  transport: { type: "stdio", command: "notes-mcp", args: [], environmentKeys: [], cwd: null }
};

export async function seedRecords(engine, automations, modelUrl) {
  const ENDPOINT = endpointAt(modelUrl);
  const { Effect } = engine.effect;
  const { McpStore } = await engine.load("persistence/mcp/store.js");
  const { ModelEndpointStore } = await engine.load("persistence/model-endpoints/store.js");
  const { AutomationQueue } = await engine.load("persistence/automations/queue.js");
  const { AutomationId } = await engine.load("persistence/automations/model.js");
  const { ChatWriteStore } = await engine.load("persistence/chat/store.js");
  const { ToolExecutionStore } = await engine.load("persistence/tools/store.js");
  const byName = new Map(automations.map((automation) => [automation.name, automation.task_id]));

  const startRun = (lease, text) =>
    Effect.gen(function* () {
      const chat = yield* ChatWriteStore;
      const id = `run-${lease.payload.automationRunId}`;
      const started = yield* chat.start({
        sessionId: lease.payload.sessionId,
        clientId: id,
        requestHash: `${id}-hash`,
        assistantMessageId: `${id}-answer`,
        message: {
          message_id: id,
          client_id: id,
          created_at: new Date().toISOString(),
          role: "interaction",
          kind: "assignment",
          from: { source: "automation", id: lease.payload.automationId, name: lease.payload.name },
          content: text,
          automation: {
            task_id: lease.payload.automationId,
            name: lease.payload.name,
            prompt: text,
            context_mode: lease.payload.contextMode
          }
        },
        automation: {
          automationId: AutomationId.make(lease.payload.automationId),
          attemptId: lease.payload.automationRunId,
          name: lease.payload.name
        },
        automationLease: { id: lease.id, token: lease.token },
        automationPrompt: text,
        automationContextMode: lease.payload.contextMode
      });
      if (started._tag !== RUN_START_TAG.started)
        throw new Error(`Automation run did not start: ${started._tag}`);
      return { chat, id, started };
    });

  const settle = (queue, lease, sessionId, runId, result) =>
    Effect.promise(async () =>
      Promise.resolve(
        queue.jobs.complete({
          ...lease,
          completedAt: Date.now(),
          result: { chatRunId: runId, chatSessionId: sessionId, ...result }
        })
      )
    );

  await engine.run(
    Effect.gen(function* () {
      const mcp = yield* McpStore;
      yield* mcp.create(MCP_SERVER);
      const stored = yield* mcp.get(MCP_SERVER.name);
      if (stored === null || stored.enabled)
        throw new Error("The seeded MCP server must be saved disabled");
      const endpoints = yield* ModelEndpointStore;
      yield* endpoints.updateSettings({ chat: [ENDPOINT] });
      const settings = yield* endpoints.settings();
      if (!settings.chat.some((endpoint) => endpoint.id === ENDPOINT.id))
        throw new Error("The seeded model server was not saved");

      const queue = yield* AutomationQueue;
      const wanted = ["Morning briefing", "Weekly review", "Inbox watcher"].map((name) => {
        const id = byName.get(name);
        if (id === undefined) throw new Error(`No Automation named ${name}`);
        return id;
      });
      for (const id of wanted) yield* queue.requestRun(AutomationId.make(id));
      const leases = yield* Effect.promise(async () =>
        queue.jobs.claim({
          workerId: "seed",
          now: Date.now(),
          limit: 20,
          leaseDurationMs: 6 * 3_600_000
        })
      );
      const ours = new Set();
      const leaseOf = (name) => {
        const lease = leases.find((entry) => entry.payload.automationId === byName.get(name));
        if (lease === undefined) throw new Error(`${name} was not claimed`);
        ours.add(lease.id);
        return lease;
      };

      const done = leaseOf("Morning briefing");
      const first = yield* startRun(
        done,
        "Read my calendar and unread mail and write a short briefing."
      );
      yield* first.chat.finish({
        runId: first.started.runId,
        messages: [
          ...first.started.activeMessages,
          {
            message_id: `${first.id}-answer`,
            role: "assistant",
            content: "Two meetings today and nothing urgent in your mail.",
            created_at: new Date().toISOString()
          }
        ]
      });
      yield* settle(queue, done, done.payload.sessionId, first.started.runId, {
        status: "ended",
        outcome: "finished",
        result: "Two meetings today and nothing urgent in your mail.",
        error: null
      });

      const failing = leaseOf("Weekly review");
      const second = yield* startRun(failing, "Summarize what changed in each Space this week.");
      yield* second.chat.fail({
        runId: second.started.runId,
        code: "provider_error",
        message: "The model server returned an error."
      });
      yield* settle(queue, failing, failing.payload.sessionId, second.started.runId, {
        status: "ended",
        outcome: "failed",
        result: null,
        error: "The model server returned an error."
      });

      const waiting = leaseOf("Inbox watcher");
      const third = yield* startRun(waiting, "Flag mail from the legal team and add a Task.");
      const tools = yield* ToolExecutionStore;
      const asked = {
        message_id: "watch-ask",
        role: "assistant",
        content: null,
        created_at: new Date().toISOString(),
        tool_calls: [
          {
            id: "watch-approve-1",
            type: "function",
            function: {
              name: "file_write",
              arguments: JSON.stringify({
                path: "legal/flagged.md",
                content: "Reply from legal arrived."
              })
            }
          }
        ]
      };
      yield* third.chat.checkpoint({
        runId: third.started.runId,
        messages: [...third.started.activeMessages, asked]
      });
      const identity = {
        runId: third.started.runId,
        sessionId: waiting.payload.sessionId,
        toolCallId: "watch-approve-1",
        toolName: "file_write",
        changesState: true,
        arguments: { path: "legal/flagged.md", content: "Reply from legal arrived." }
      };
      yield* tools.begin(identity);
      yield* tools.pause(identity, { reason: "approval", preview: "Create legal/flagged.md" });
      for (const lease of leases) {
        if (lease.id !== waiting.id && ours.has(lease.id)) continue;
        yield* Effect.promise(async () =>
          Promise.resolve(queue.jobs.release({ ...lease, releasedAt: Date.now() }))
        );
      }
    })
  );
}
