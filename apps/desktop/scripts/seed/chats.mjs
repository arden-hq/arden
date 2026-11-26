import { deflateSync } from "node:zlib";

import { RUN_START_TAG } from "../../../../tooling/engine-values.mjs";

const DAY = 86_400_000;
const BASE = Date.parse("2026-11-20T09:00:00.000Z");
let tick = 0;
const stamp = () => new Date(BASE + tick++ * 20_000).toISOString();

const call = (id, name, args) => ({
  id,
  type: "function",
  function: { name, arguments: JSON.stringify(args) }
});
const user = (id, content) => ({
  message_id: id,
  client_id: id,
  role: "user",
  content,
  created_at: stamp()
});
const assistant = (id, content, toolCalls) => ({
  message_id: id,
  role: "assistant",
  content,
  created_at: stamp(),
  ...(toolCalls === undefined ? {} : { tool_calls: toolCalls })
});
const result = (id, toolCallId, content, data) => ({
  message_id: id,
  role: "tool",
  tool_call_id: toolCallId,
  content,
  ...(data === undefined ? {} : { data }),
  created_at: stamp()
});

const crc = (() => {
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  return (bytes) => {
    let c = 0xffffffff;
    for (const byte of bytes) c = table[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
})();

const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc(body), body.length + 4);
  return out;
};

const chartPng = () => {
  const width = 480;
  const height = 240;
  const bars = [60, 95, 80, 140, 120, 180, 205];
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 3 + 1);
    for (let x = 0; x < width; x += 1) {
      const bar = Math.floor((x - 30) / 62);
      const inBar =
        bar >= 0 &&
        bar < bars.length &&
        (x - 30) % 62 < 44 &&
        height - 20 - y < bars[bar] &&
        y < height - 20;
      const color = inBar ? [74, 120, 220] : [247, 247, 244];
      raw[row + 1 + x * 3] = color[0];
      raw[row + 2 + x * 3] = color[1];
      raw[row + 3 + x * 3] = color[2];
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0))
  ]);
};

const ANSWER_SOURCE = [
  "root = Stack([head, totals, gallery, table])",
  'head = Header("Launch readiness", "Three of four checks pass")',
  'totals = Summary([Metric("Done", 3, "number"), Metric("Waiting", 1, "number")])',
  'gallery = Gallery([Photo("https://picsum.photos/seed/harbour/480/320", "Harbour at dusk"), Photo("https://picsum.photos/seed/oldtown/480/320", "Old town")])',
  'table = Table([Col("Check", ["Release notes", "Pricing page", "Press kit", "Legal review"]), Col("Status", ["Done", "Done", "Done", "Waiting"])])'
].join("\n");

export async function seedChats(engine, ids) {
  const { Effect } = engine.effect;
  const { SessionStore } = await engine.load("persistence/sessions/store.js");
  const { ChatWriteStore } = await engine.load("persistence/chat/store.js");
  const { ToolExecutionStore } = await engine.load("persistence/tools/store.js");
  const { CapabilityOfferStore } = await engine.load("persistence/capability-offers/store.js");
  const { WorkStore } = await engine.load("persistence/work/store.js");
  const { ConversationArtifacts } = await engine.load("artifacts/conversation.js");
  const { preserveBrowserScreenshot } = await engine.load("tools/browser-screenshot.js");
  const answerUi = await engine.lib("libs/answer-ui/dist/index.js");
  const answerFence = await engine.lib("libs/answer-ui/dist/fence.js");
  const parsed = answerUi.readAnswerBlock(ANSWER_SOURCE);
  if (parsed === undefined || !parsed.root || parsed.meta.errors.length > 0)
    throw new Error("The seeded answer block does not parse to a root");
  const answerBlock = `\`\`\`${answerFence.ANSWER_UI_FENCE}\n${ANSWER_SOURCE}\n\`\`\``;

  const begin = (name, spaceId, firstText, extra = {}) =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore;
      const chat = yield* ChatWriteStore;
      const session = yield* sessions.create({
        name,
        ...(spaceId === undefined ? {} : { spaceId })
      });
      const first = { ...user(`${name}-ask`, firstText), ...extra };
      const started = yield* chat.start({
        sessionId: session.sessionId,
        clientId: first.client_id,
        requestHash: first.message_id,
        assistantMessageId: `${name}-answer`,
        message: first
      });
      if (started._tag !== RUN_START_TAG.started)
        throw new Error(`Chat ${name} did not start: ${started._tag}`);
      return { sessionId: session.sessionId, started, chat };
    });

  const complete = (name, spaceId, firstText, build, extra = {}) =>
    Effect.gen(function* () {
      const { sessionId, started, chat } = yield* begin(name, spaceId, firstText, extra);
      const built = yield* build({ sessionId, runId: started.runId });
      const messages = built.map((message, index) =>
        index === built.length - 1 ? { ...message, message_id: `${name}-answer` } : message
      );
      yield* chat.finish({
        runId: started.runId,
        messages: [...started.activeMessages, ...messages]
      });
      return sessionId;
    });

  const launchChat = complete(
    "Plan the launch email",
    ids.launch,
    "Draft the launch email and tell me if we are ready.",
    ({ sessionId, runId }) =>
      Effect.gen(function* () {
        const artifacts = yield* ConversationArtifacts;
        const shot = yield* Effect.promise(() =>
          preserveBrowserScreenshot({
            output: {
              result: "Captured the dashboard.",
              data: {
                url: "https://example.com/dashboard",
                captured_at: "2026-11-24T09:00:00.000Z"
              },
              modelContent: [
                { type: "image", media_type: "image/png", data: chartPng().toString("base64") }
              ]
            },
            artifacts,
            sessionId,
            runId,
            toolCallId: "l-shot",
            signal: new AbortController().signal,
            imageInput: undefined
          })
        );
        const reference = shot.result.split("\n").at(-1);
        return [
          assistant("l-1", "I will check the notes and the signup numbers first.", [
            call("l-search", "web_search", {
              query: "product launch email subject line best practices"
            }),
            call("l-read", "file_read", { path: "notes/launch.md" }),
            call("l-shot", "browser_screenshot", {})
          ]),
          result(
            "l-r1",
            "l-search",
            "Top results: 1. Short subjects under 45 characters open better. 2. Name the benefit, not the product."
          ),
          result(
            "l-r2",
            "l-read",
            "# Launch 2.0\n- Ship Tuesday\n- Pricing page live\n- Legal review pending"
          ),
          result("l-r3", "l-shot", shot.result),
          assistant(
            "l-final",
            `Here is the draft. Subject: "Automations, now in one place".\n\nThe dashboard shows signups climbing.\n\n${reference}\n\n${answerBlock}`
          )
        ];
      })
  );

  const handoffChat = complete(
    "Continue the launch email",
    ids.launch,
    "Continue the launch email draft and confirm the ship date with legal before sending.",
    () =>
      Effect.succeed([
        assistant(
          "h-final",
          "Picking it up from the earlier chat. I will confirm the date with legal first."
        )
      ]),
    {
      role: "interaction",
      kind: "message",
      from: { source: "agent", id: "plan-the-launch-email~a1b2c3", name: "Plan the launch email" },
      from_chat: { session_id: "seed-source-chat", session_ref: "plan-the-launch-email~a1b2c3" }
    }
  );

  const terminalChat = complete(
    "Check disk usage",
    undefined,
    "How full is my disk, and what is the biggest folder in Downloads?",
    () =>
      Effect.succeed([
        assistant("t-1", null, [
          call("t-exec", "exec_command", {
            command: "df -h / && du -sh ~/Downloads/* | sort -rh | head -3",
            description: "Check disk usage"
          })
        ]),
        result(
          "t-r1",
          "t-exec",
          "Filesystem  Size  Used  Avail Capacity\n/dev/disk3s1  460Gi  312Gi  148Gi  68%\n4.2G\t/Users/me/Downloads/footage\n1.1G\t/Users/me/Downloads/installers\n320M\t/Users/me/Downloads/receipts"
        ),
        assistant(
          "t-final",
          "The disk is 68% full with 148 GB free. The biggest folder in Downloads is `footage` at 4.2 GB."
        )
      ])
  );

  const capabilityChat = complete(
    "Connect a tracker",
    ids.home,
    "Connect Linear so you can read my tasks.",
    ({ sessionId, runId }) =>
      Effect.gen(function* () {
        const need = "Linear tasks";
        const data = {
          need,
          candidates: [
            {
              kind: "mcp_preset",
              id: "linear",
              title: "Linear",
              description: "Read and update issues in your Linear workspace.",
              setup_url: null
            }
          ]
        };
        const identity = {
          runId,
          sessionId,
          toolCallId: "c-propose",
          toolName: "capability_propose",
          changesState: false,
          arguments: { need }
        };
        const tools = yield* ToolExecutionStore;
        yield* tools.begin(identity);
        yield* tools.complete(identity, {
          content: "Offered one connection.",
          preview: "Offered Linear",
          data,
          host: { kind: "tool", presentation: "conversation" }
        });
        const offers = yield* CapabilityOfferStore;
        yield* offers.record({
          sessionId,
          runId,
          toolCallId: "c-propose",
          candidates: [{ kind: "preset", id: "linear", title: "Linear" }],
          connected: []
        });
        return [
          assistant("c-1", null, [
            { ...call("c-propose", "capability_propose", { need }), presentation: "conversation" }
          ]),
          result("c-r1", "c-propose", "Offered one connection."),
          assistant("c-final", "Connect Linear above and I will read your tasks.")
        ];
      })
  );

  const browserChat = complete(
    "Compare two laptops",
    ids.home,
    "Open the two laptop pages and tell me which has the better battery.",
    () =>
      Effect.succeed([
        assistant("b-1", null, [
          call("b-open", "browser_open", { url: "https://example.com/laptops/air-14" })
        ]),
        result(
          "b-r1",
          "b-open",
          "Opened https://example.com/laptops/air-14 (Air 14, battery life 18 hours)."
        ),
        assistant("b-2", null, [call("b-snap", "browser_snapshot", {})]),
        result(
          "b-r2",
          "b-snap",
          "Page: Air 14. Battery: up to 18 hours video playback. Weight 1.2 kg. Price 1,199."
        ),
        assistant(
          "b-final",
          "The Air 14 lasts up to 18 hours on video playback, which is the better battery of the two."
        )
      ])
  );

  const failedChat = Effect.gen(function* () {
    const { sessionId, started, chat } = yield* begin(
      "Summarize the inbox",
      undefined,
      "Summarize what came in this week."
    );
    yield* chat.fail({
      runId: started.runId,
      code: "provider_unavailable",
      message: "The model server did not answer. Check the model server in Settings."
    });
    return sessionId;
  });

  const approvalChat = Effect.gen(function* () {
    const { sessionId, started, chat } = yield* begin(
      "Tidy the receipts folder",
      ids.home,
      "Rename the receipts folder files so they start with the date."
    );
    const tools = yield* ToolExecutionStore;
    yield* chat.checkpoint({
      runId: started.runId,
      messages: [
        ...started.activeMessages,
        assistant("approve-ask", null, [
          call("approve-1", "file_write", {
            path: "receipts/2026-11-rename-plan.md",
            content: "2026-11-03 power bill\n2026-11-09 groceries"
          })
        ])
      ]
    });
    const identity = {
      runId: started.runId,
      sessionId,
      toolCallId: "approve-1",
      toolName: "file_write",
      changesState: true,
      arguments: {
        path: "receipts/2026-11-rename-plan.md",
        content: "2026-11-03 power bill\n2026-11-09 groceries"
      }
    };
    yield* tools.begin(identity);
    yield* tools.pause(identity, {
      reason: "approval",
      preview: "Create receipts/2026-11-rename-plan.md"
    });
    const work = yield* WorkStore;
    yield* work.createFromChat({
      scope: { kind: "space", spaceId: ids.home },
      input: {
        key: "receipt-dates",
        text: "Put the date first in every receipt file name",
        owner: "user"
      },
      sessionId,
      runId: started.runId,
      capture: { basis: "explicit", reason: "Asked for in this chat." }
    });
    return sessionId;
  });

  const questionChat = Effect.gen(function* () {
    const { sessionId, started, chat } = yield* begin(
      "Pick a release date",
      ids.launch,
      "Which day should we ship?"
    );
    const work = yield* WorkStore;
    const content = {
      prompt: "Which day should we ship Launch 2.0?",
      detail: "Legal review lands Thursday; Friday ships carry a weekend support risk.",
      choices: [
        { id: "tue", label: "Tuesday", detail: "Before legal review ends" },
        { id: "thu", label: "Thursday" },
        { id: "mon", label: "Next Monday" }
      ]
    };
    const question = yield* work.askQuestion({
      runId: started.runId,
      toolCallId: "ask-1",
      content
    });
    yield* chat.finish({
      runId: started.runId,
      messages: [
        ...started.activeMessages,
        assistant("q-1", null, [
          call("ask-1", "ask_user", {
            prompt: content.prompt,
            detail: content.detail,
            choices: ["Tuesday", "Thursday", "Next Monday"]
          })
        ]),
        result(
          "q-r1",
          "ask-1",
          `Asked question_id ${question.question_id}. The user sees it as a card in Chat.`
        ),
        {
          ...assistant(
            "Pick a release date-answer",
            "I asked which day to ship. I will carry on once you pick."
          ),
          created_at: stamp()
        }
      ]
    });
    return sessionId;
  });

  const failedTaskChat = Effect.gen(function* () {
    const sessions = yield* SessionStore;
    const chat = yield* ChatWriteStore;
    const session = yield* sessions.create({ name: "Publish the changelog", spaceId: ids.launch });
    const work = yield* WorkStore;
    const task = yield* work.createInChat(session.sessionId, {
      request: "Publish the changelog\nPost it on the site and the mailing list."
    });
    const first = user("changelog-ask", "Publish the changelog.");
    const started = yield* chat.start({
      sessionId: session.sessionId,
      clientId: first.client_id,
      requestHash: first.message_id,
      assistantMessageId: "changelog-answer",
      message: first,
      continuesTask: { itemId: task.item_id }
    });
    if (started._tag !== RUN_START_TAG.started)
      throw new Error(`Task run did not start: ${started._tag}`);
    yield* chat.fail({
      runId: started.runId,
      code: "provider_error",
      message: "The model server returned an error while publishing."
    });
    return session.sessionId;
  });

  return engine.run(
    Effect.gen(function* () {
      const launch = yield* launchChat;
      const terminal = yield* terminalChat;
      const handoff = yield* handoffChat;
      const capability = yield* capabilityChat;
      const browser = yield* browserChat;
      const failed = yield* failedChat;
      const approval = yield* approvalChat;
      const question = yield* questionChat;
      const failedTask = yield* failedTaskChat;
      const chat = yield* ChatWriteStore;
      yield* chat.enqueue({
        sessionId: approval,
        clientId: "queued-1",
        message: "When that is done, also list the three biggest receipts.",
        images: []
      });
      return {
        launch,
        handoff,
        capability,
        terminal,
        browser,
        failed,
        approval,
        question,
        failedTask
      };
    })
  );
}
