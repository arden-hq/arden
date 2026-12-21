import { createServer } from "node:http";
import { parseJson } from "../../../../tooling/json-edge.mjs";

import { CURSOR_PANE_READY_PATH, CURSOR_SCENE, SCENES } from "./scenes.mjs";

const HANG_STEP = "hang";

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Launch 2.0 pricing</title>
<style>body{font:16px system-ui;margin:0;padding:48px;background:#f4f1ea;color:#1d1b16}h1{font-size:34px}
.plans{display:flex;gap:16px;margin-top:24px}.plan{background:#fff;border-radius:14px;padding:20px 24px;min-width:160px}
button{font:inherit;padding:10px 18px;border-radius:10px;border:0;background:#1d1b16;color:#fff;margin-top:12px}</style></head>
<body><h1>Launch 2.0 pricing</h1><p>Pick a plan for the new release.</p>
<div class="plans"><div class="plan"><b>Personal</b><p>12 per month</p><button>Choose Personal</button></div>
<div class="plan"><b>Team</b><p>40 per month</p><button>Choose Team</button></div></div></body></html>`;

const TERMINAL_COMMAND = "echo 'dev server listening on :3000'; sleep 3600";

const text = (content) => (typeof content === "string" ? content : JSON.stringify(content ?? ""));

const lastUserIndex = (messages) => messages.findLastIndex((message) => message.role === "user");

const finishedTools = (messages) =>
  messages.slice(lastUserIndex(messages) + 1).filter((message) => message.role === "tool");

const lastUserText = (messages) => text(messages[lastUserIndex(messages)]?.content);

const toolCall = (name, args) => ({ name, arguments: JSON.stringify(args) });

const openedTab = (results) => /browser-tab-[\w-]+/.exec(text(results[0]?.content))?.[0];

function browserStep(origin, results) {
  const tab = openedTab(results);
  if (results.length === 0) return toolCall("browser_open", { url: `${origin}/` });
  if (tab === undefined) return undefined;
  if (results.length === 1) return toolCall("browser_snapshot", { tab_ref: tab });
  if (results.length === 2) {
    const snapshot = text(results[1].content);
    const node = /Choose Team"[^\n]*ref=(e\d+)/.exec(snapshot)?.[1] ?? "e3";
    const snapshotRef = /snap-[\w]+/.exec(snapshot)?.[0];
    return toolCall("browser_act", {
      tab_ref: tab,
      profile_ref: "default",
      origin,
      action: "hover",
      target: { node_ref: node },
      ...(snapshotRef === undefined ? {} : { snapshot_ref: snapshotRef })
    });
  }
  return "hang";
}

function terminalStep(results) {
  if (results.length === 0) {
    return toolCall("code_mode", {
      code: `return await arden.shell.exec_command({ cmd: ${JSON.stringify(TERMINAL_COMMAND)}, access: "host", tty: true, yield_time_ms: 1000 })`
    });
  }
  return "hang";
}

function nextStep(origin, messages) {
  const ask = lastUserText(messages);
  const results = finishedTools(messages);
  if (ask === SCENES[CURSOR_SCENE].message && results.length >= 3) return undefined;
  if (ask === SCENES.mail.message) {
    if (results.length === 0)
      return toolCall("run_action", {
        action: "email_compose",
        input: {
          to: "mira@example.org",
          subject: "Agenda for Friday",
          body: "Hi Mira,\n\nCould you take a look at the agenda on Friday? I’d love your thoughts before we share it with the team.\n\nThanks,\nSam"
        }
      });
    return undefined;
  }
  if (ask.includes("pricing page")) return browserStep(origin, results);
  if (ask.includes("dev server")) return terminalStep(results);
  return undefined;
}

function chunk(id, delta, finish) {
  return `data: ${JSON.stringify({
    id,
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model: "local-chat",
    choices: [{ index: 0, delta, finish_reason: finish ?? null }]
  })}\n\n`;
}

function streamAnswer(response, step, held) {
  response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  const id = `fake-${Date.now()}`;
  if (step === HANG_STEP) {
    response.write(chunk(id, { role: "assistant", content: "" }));
    held.add(response);
    response.on("close", () => held.delete(response));
    return;
  }
  if (step === undefined) {
    response.write(chunk(id, { role: "assistant", content: "Done." }));
    response.write(chunk(id, {}, "stop"));
  } else {
    response.write(
      chunk(id, {
        role: "assistant",
        tool_calls: [
          {
            index: 0,
            id: `call_${Date.now()}`,
            type: "function",
            function: { name: step.name, arguments: step.arguments }
          }
        ]
      })
    );
    response.write(chunk(id, {}, "tool_calls"));
  }
  response.write("data: [DONE]\n\n");
  response.end();
}

export async function startFakeModel() {
  const held = new Set();
  const pointing = new Map();
  let origin = "";
  const server = createServer((request, response) => {
    const target = new URL(request.url ?? "/", origin);
    if (request.method === "POST" && target.pathname === CURSOR_PANE_READY_PATH) {
      const release =
        request.headers.origin === undefined
          ? pointing.get(target.searchParams.get("tab"))
          : undefined;
      response.writeHead(release === undefined ? 404 : 204).end();
      release?.();
      return;
    }
    if (request.method === "GET") {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(PAGE);
      return;
    }
    const parts = [];
    request.on("data", (part) => parts.push(part));
    request.on("end", () => {
      let messages = [];
      try {
        messages = parseJson(Buffer.concat(parts).toString("utf8")).messages ?? [];
      } catch {}
      const step = nextStep(origin, messages);
      if (lastUserText(messages) === SCENES[CURSOR_SCENE].message) {
        const results = finishedTools(messages);
        const tab = openedTab(results);
        if (results.length === 2 && tab !== undefined) {
          const release = () => {
            pointing.delete(tab);
            held.delete(response);
            streamAnswer(response, step, held);
          };
          pointing.set(tab, release);
          held.add(response);
          response.once("close", () => {
            if (pointing.get(tab) === release) pointing.delete(tab);
            held.delete(response);
          });
          return;
        }
      }
      streamAnswer(response, step, held);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  const close = () => {
    for (const response of held) response.destroy();
    server.close();
  };
  return { port: server.address().port, origin, close };
}
