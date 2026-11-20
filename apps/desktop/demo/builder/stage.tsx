import { INTERACTION_KIND, INTERACTION_SOURCE, ROLE } from "@arden-hq/std/message-vocabulary";
import { setSystemTime } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { sendMessage } from "@/actions/messages";
import { navigateHome, navigateToSpace, navigateToSession } from "@/actions/navigation";
import { App } from "@/app/App";
import { HandNote } from "@/app/HandNote";
import { ICON_STROKE, IconContext } from "@/components/iconContext";
import { MOTION_CSS_VARIABLES } from "@/lib/motion/tokens";
import { getState, setState } from "@/stores/index";
import { installDesktop } from "../setup/desktop";
import { Daemon, updateRow } from "./daemon";
import { settledHtml, windowHtml } from "./html";
import type { CapturedScene, MacCue, Step } from "./steps";
import { chatRow, SPACE, type Json, TOOLS, type ToolName } from "./world";

const OUT = new URL("../../../../landing/.capture/", import.meta.url).pathname;
const INVOICE = readFileSync(new URL("../../../../landing/public/demo/shots/invoice.png", import.meta.url)).toString("base64");

const sleep = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));
const withIcons = (node: ReactNode) => <IconContext.Provider value={{ color: "currentColor", strokeWidth: ICON_STROKE }}>{node}</IconContext.Provider>;

interface ToolCallRow {
  readonly id: string;
  readonly execution: string;
}
export function toolCallRow(id: string, name: ToolName, args: Json, ms: number, startedAt: number, data?: Json) {
  const tool = TOOLS[name];
  return {
    id, name, arguments: JSON.stringify(args), execution: tool.execution, started_at: startedAt,
    display_name: tool.display_name, kind: tool.kind, source: tool.source, duration_ms: ms,
    ...(tool.execution === "provider" ? { result: "ok", ...(data === undefined ? {} : { data }) } : {})
  };
}
export const assistantStep = (id: string, call: ToolCallRow, at: number): Json => ({
  message_id: id, role: ROLE.assistant, content: "", created_at: new Date(at).toISOString(), tool_calls: [call],
  output_parts: [{ type: "tool_call", tool_call_id: call.id, execution: call.execution, source_index: 0 }]
});
export const toolRow = (id: string, at: number, content = "ok", data?: Json): Json => ({
  message_id: `tool-${id}`, role: ROLE.tool, content, tool_call_id: id, created_at: new Date(at).toISOString(), ...(data === undefined ? {} : { data })
});
const textRow = (id: string, text: string, at: string): Json => ({ message_id: id, role: "assistant", content: text, created_at: at, output_parts: [{ type: "text", text, phase: "final_answer", source_index: 0 }] });

export class Stage {
  readonly steps: Step[] = [];
  private ids = 0;
  private replied = false;
  private note: { readonly host: HTMLElement; readonly root: Root } | undefined;
  private noteAnswered: string | undefined;

  private constructor(
    readonly name: string,
    readonly daemon: Daemon,
    private readonly host: HTMLElement,
    private readonly root: Root,
    private readonly restoreCanvas: () => void
  ) {}

  static async open(name: string, start: string): Promise<Stage> {
    const descriptor = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, "transferControlToOffscreen");
    Object.defineProperty(HTMLCanvasElement.prototype, "transferControlToOffscreen", {configurable:true,value:undefined});
    const restoreCanvas = () => {
      if (descriptor) Object.defineProperty(HTMLCanvasElement.prototype, "transferControlToOffscreen", descriptor);
      else Reflect.deleteProperty(HTMLCanvasElement.prototype, "transferControlToOffscreen");
    };
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    const daemon = new Daemon(new Date(start), setSystemTime);
    installDesktop(daemon.desktop());
    setState({ connected: true, prefs: { ...getState().prefs, onboarding: "done" } });
    const host = document.createElement("div");
    host.id = "app";
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(withIcons(<App />)));
    await sleep(1000);
    return new Stage(name, daemon, host, root, restoreCanvas);
  }

  get world() {
    return this.daemon.world;
  }
  advance(ms: number): void {
    this.daemon.advance(ms);
  }
  iso(): string {
    return this.daemon.iso();
  }

  async openChat(sessionId: string): Promise<void> {
    await act(async () => void navigateToSession(sessionId));
    await sleep(1200);
  }
  async openSpace(): Promise<void> {
    await act(async () => void navigateToSpace(SPACE.key));
    await sleep(1500);
  }
  async openHome(): Promise<void> {
    await act(async () => void navigateHome());
    await this.refocus();
    await sleep(1500);
  }
  async refocus(): Promise<void> {
    await act(async () => void window.dispatchEvent(new Event("focus")));
  }

  async frame(hold = 900, settleMs = 2000): Promise<void> {
    await sleep(settleMs);
    const html = windowHtml(this.host, new Set(this.note ? [this.note.host] : []));
    this.steps.push({ kind: "frame", html, hold, ...(this.replied ? { read: true } : {}) });
    this.replied = false;
  }

  wait(ms: number): void {
    this.steps.push({ kind: "wait", ms });
  }

  mac(cue: MacCue): void {
    this.steps.push({ kind: "mac", cue });
  }

  async click(selector: string, text?: string): Promise<void> {
    const el = this.require(selector, text);
    this.steps.push({ kind: "await", selector: text === undefined ? selector : this.pathTo(el) });
    await act(async () => el.click());
  }

  async press(selector: string, tip?: string): Promise<void> {
    const el = this.require(selector);
    this.steps.push({ kind: "press", selector, ...(tip === undefined ? {} : { tip }) });
    await act(async () => el.click());
  }

  async hover(selector: string): Promise<void> {
    const el = this.require(selector);
    this.steps.push({ kind: "await", selector });
    await act(async () => {
      el.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }));
      el.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
    });
    await sleep(1800);
  }

  async tap(selector: string): Promise<void> {
    const el = this.require(selector);
    await act(async () => el.click());
  }

  async foldSidebar(): Promise<void> {
    const selector = 'button[aria-label="Collapse sidebar"]';
    const el = this.require(selector);
    this.steps.push({ kind: "press", selector }, { kind: "fold-sidebar" });
    await act(async () => el.click());
  }

  query(selector: string): HTMLElement | null {
    return this.host.querySelector<HTMLElement>(selector) ?? document.querySelector<HTMLElement>(selector);
  }

  async send(sessionId: string, text: string): Promise<Run> {
    let run: Run | undefined;
    this.world.onMessage = (body) => {
      const id = String(body.client_id);
      run = this.admit(sessionId, { message_id: id, client_id: id, content: String(body.message) });
      return { run_id: run.runId, session_id: sessionId, status: "running", client_id: id };
    };
    await act(async () => void sendMessage(text));
    if (!run) throw new Error(`the send in ${sessionId} never reached the daemon`);
    return run;
  }

  admit(sessionId: string, user: Json, opts: { announce?: boolean; run?: Json } = {}): Run {
    const n = ++this.ids;
    const run = new Run(this, sessionId, `run-${n}`, `msg-${n}`);
    run.turnId = this.daemon.admit(sessionId, run.runId, run.root, user, opts);
    return run;
  }

  settled(): void {
    this.replied = true;
  }

  async handIt(to: string, line: string): Promise<Run> {
    const note = await this.noteWindow();
    let answer: (value: Json) => void = () => undefined;
    this.world.capture = () => new Promise((resolve) => (answer = resolve));
    this.mac("mail-in");
    this.wait(1300);
    this.mac("keys");
    this.wait(450);
    this.mac("shoot");
    this.daemon.present({ kind: "captured", captureId: "cap-invoice", image: { mediaType: "image/jpeg", data: INVOICE }, appName: "Mail" });
    await sleep(600);
    this.steps.push({ kind: "note", html: settledHtml(note) });
    this.wait(1300);
    await sleep(2200);
    this.steps.push({ kind: "note", html: settledHtml(note) });
    this.wait(500);
    this.mac("mail-out");
    const userId = "capture:cap-invoice";
    const run = this.admit(to, { message_id: userId, client_id: userId, content: "", images: [{ type: "image", media_type: "image/png", data: INVOICE }] }, { announce: true });
    answer({ kind: "moved", session_id: to, name: String(this.world.rows.get(to)?.name), line, client_id: userId });
    await sleep(1800);
    this.noteAnswered = settledHtml(note);
    return run;
  }

  showAnswer(): void {
    if (this.noteAnswered === undefined) throw new Error("showAnswer before handIt");
    this.steps.push({ kind: "note", html: this.noteAnswered });
  }

  async openFromNote(ms = 3200): Promise<void> {
    const open = this.note?.host.querySelector<HTMLButtonElement>(".hand-note__actions button");
    if (!open) throw new Error("the note has no Open");
    this.steps.push({ kind: "note-open", ms }, { kind: "note", html: null }, { kind: "mac", cue: "release-wide" });
    await act(async () => open.click());
    await sleep(400);
  }

  private async noteWindow(): Promise<HTMLElement> {
    if (this.note) return this.note.host;
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(withIcons(<HandNote />)));
    this.note = { host, root };
    return host;
  }

  updateReady(version: string): void {
    this.daemon.setUpdate({
      state: { kind: "ready", version, followed: false },
      row: updateRow("Update ready", { trailing: "Restart", trailingAction: true, attention: true, action: "install", title: `Arden ${version} is ready` })
    });
  }

  async restartForUpdate(run: Run, version: string): Promise<void> {
    const daemon = this.daemon;
    daemon.whenUpdateActs(() =>
      daemon.setUpdate({ state: { kind: "restarting", version, runs: 1 }, row: updateRow("Pausing 1 run…", { busy: true, attention: true, enabled: false }) })
    );
    await this.press("button.update-pill", `Arden ${version} is ready · Restart to update`);
    daemon.setService("draining");
    await this.frame(1400, 1500);
    this.advance(2000);
    this.world.serviceReady = false;
    daemon.setService("restarting");
    daemon.dropStreams("Arden is restarting");
    this.mac("quit");
    await this.frame(0, 1500);
    this.wait(500);
    this.mac("relaunch");
    run.saveSoFar();
    this.advance(6000);
    daemon.setUpdate({ state: { kind: "current", version }, row: updateRow(`Arden ${version} is up to date`) });
    this.world.serviceReady = true;
    daemon.setService("ready");
    daemon.activity(run.sessionId, { run_status: "running" });
    await this.frame(0, 2500);
    this.mac("back");
    this.wait(2000);
  }

  async finish(): Promise<void> {
    mkdirSync(OUT, { recursive: true });
    const scene: CapturedScene = { scene: this.name, steps: this.steps };
    writeFileSync(`${OUT}${this.name}.json`, JSON.stringify(scene));
    const attrs = Object.fromEntries([...document.documentElement.attributes].map((a) => [a.name, a.value]));
    writeFileSync(`${OUT}window.json`, JSON.stringify({ attrs, motion: MOTION_CSS_VARIABLES }));
    this.close();
    console.log(`[demo] ${this.name}: ${this.steps.filter((step) => step.kind === "frame").length} frames`);
  }

  close(): void {
    if (this.note) this.note.root.unmount();
    this.note?.host.remove();
    this.root.unmount();
    this.host.remove();
    this.daemon.dispose();
    this.restoreCanvas();
    const problems = [...new Set(this.daemon.problems)];
    if (problems.length > 0) throw new Error(`${this.name}:\n${problems.join("\n")}`);
  }

  private require(selector: string, text?: string): HTMLElement {
    const el =
      text === undefined
        ? this.query(selector)
        : [...document.querySelectorAll<HTMLElement>(selector)].find((candidate) => (candidate.textContent ?? "").includes(text));
    if (!el) throw new Error(`${this.name}: nothing matches ${selector}${text === undefined ? "" : ` with “${text}”`}`);
    return el;
  }

  private pathTo(el: HTMLElement): string {
    const parts: string[] = [];
    for (let node: Element | null = el; node && node !== document.body && node !== this.host; node = node.parentElement) {
      const index = node.parentElement ? [...node.parentElement.children].indexOf(node) + 1 : 1;
      parts.unshift(`${node.tagName.toLowerCase()}:nth-child(${index})`);
    }
    if (!this.host.contains(el)) throw new Error(`${this.name}: ${el.className} is outside the window; click it by selector`);
    return `#app > ${parts.join(" > ")}`;
  }
}

interface ToolCall {
  readonly id: string;
  finish(ms: number, content?: string, data?: Json): void;
}

export class Run {
  turnId = "";
  private step = 0;
  private rows: Json[] = [];
  private thinking: string | undefined;
  private calls = 0;

  constructor(
    private readonly stage: Stage,
    readonly sessionId: string,
    readonly runId: string,
    readonly root: string
  ) {}

  private get daemon(): Daemon {
    return this.stage.daemon;
  }

  private next(): string {
    return this.step === 0 ? this.root : `${this.root}-turn-${this.step}`;
  }
  private take(): string {
    const id = this.next();
    this.step += 1;
    return id;
  }

  startTool(name: ToolName, args: Json): ToolCall {
    const tool = TOOLS[name];
    const id = this.take();
    const callId = `${this.runId}-call-${++this.calls}`;
    const startedAt = this.daemon.now();
    this.daemon.emit(
      this.sessionId,
      { type: "TOOL_CALL_START", tool_call_id: callId, tool_call_name: name, ...tool },
      { type: "TOOL_CALL_ARGS", tool_call_id: callId, delta: JSON.stringify(args), execution: tool.execution },
      { type: "TOOL_CALL_END", tool_call_id: callId, execution: tool.execution }
    );
    return {
      id: callId,
      finish: (ms, content = "ok", data) => {
        this.daemon.emit(this.sessionId, {
          type: "TOOL_CALL_RESULT", tool_call_id: callId, name, content, preview: content.slice(0, 120), display_name: tool.display_name,
          is_error: false, retryable: null, duration_ms: ms, data: data ?? null, execution: tool.execution, kind: tool.kind,
          ...(data?.source_refs === undefined ? {} : { source_refs: data.source_refs })
        });
        const provider = tool.execution === "provider";
        this.rows.push(
          assistantStep(id, toolCallRow(callId, name, args, ms, startedAt, provider ? data : undefined), startedAt),
          toolRow(callId, startedAt + ms, content, provider ? undefined : data)
        );
      }
    };
  }

  async tool(name: ToolName, args: Json, opts: { ms: number; think?: number; mid?: boolean }): Promise<void> {
    this.stage.advance(opts.think ?? 3200);
    const call = this.startTool(name, args);
    await this.stage.frame(800);
    if (opts.mid !== false && opts.ms > 1500) {
      this.stage.advance(opts.ms - 1000);
      await this.stage.frame(700, 1100);
      this.stage.advance(1000);
    } else this.stage.advance(opts.ms);
    call.finish(opts.ms);
  }

  think(text: string): void {
    const id = `${this.next()}-reasoning`;
    this.thinking = id;
    this.daemon.emit(this.sessionId, { type: "REASONING_MESSAGE_START", message_id: id, role: "reasoning" }, { type: "REASONING_MESSAGE_CONTENT", message_id: id, delta: text });
  }
  thought(text: string): void {
    if (this.thinking === undefined) return;
    this.daemon.emit(this.sessionId, { type: "REASONING_MESSAGE_END", message_id: this.thinking, content: text });
    this.thinking = undefined;
  }

  async reply(text: string, opts: { started?: boolean } = {}): Promise<void> {
    const id = this.take();
    const chunks = Math.max(1, Math.ceil(text.split(/\s+/).length / 5));
    if (!opts.started) this.daemon.emit(this.sessionId, { type: "TEXT_MESSAGE_START", message_id: id, role: "assistant" });
    let last = 0;
    for (let i = 1; i <= chunks; i += 1) {
      this.stage.advance(300);
      const space = text.indexOf(" ", Math.round((text.length * i) / chunks));
      const end = i === chunks || space === -1 ? text.length : space;
      this.daemon.emit(this.sessionId, { type: "TEXT_MESSAGE_CONTENT", message_id: id, delta: text.slice(last, end) });
      last = end;
      await this.stage.frame(260, 300);
    }
    this.daemon.emit(this.sessionId, { type: "TEXT_MESSAGE_PHASE", message_id: id, phase: "final_answer" }, { type: "TEXT_MESSAGE_END", message_id: id, content: text });
    this.rows.push(textRow(id, text, this.stage.iso()));
    this.stage.settled();
  }

  say(text: string, opts: { started?: boolean } = {}): void {
    const id = this.take();
    this.daemon.emit(
      this.sessionId,
      ...(opts.started ? [] : [{ type: "TEXT_MESSAGE_START", message_id: id, role: "assistant" }]),
      { type: "TEXT_MESSAGE_CONTENT", message_id: id, delta: text },
      { type: "TEXT_MESSAGE_PHASE", message_id: id, phase: "final_answer" },
      { type: "TEXT_MESSAGE_END", message_id: id, content: text }
    );
    this.rows.push(textRow(id, text, this.stage.iso()));
  }

  plan(items: readonly { readonly content: string; readonly status: "pending" | "in_progress" | "completed" }[]): void {
    this.daemon.emit(this.sessionId, { type: "todo_updated", run_id: this.runId, items });
  }

  finish(): void {
    this.daemon.finishRun(this.sessionId, this.rows);
    this.rows = [];
  }

  saveSoFar(): void {
    this.daemon.commit(this.sessionId, this.rows);
    this.rows = [];
    if (this.thinking !== undefined) this.daemon.emit(this.sessionId, { type: "model_response_reset", message_ids: [this.thinking], tool_call_ids: [] });
    this.thinking = undefined;
    this.daemon.checkpoint(this.sessionId);
  }

  spawn(agent: { readonly id: string; readonly name: string; readonly task: string }): Run {
    const args = { task: agent.task, mode: "research", name: agent.name };
    const tool = TOOLS.spawn_agent;
    const id = this.take();
    const callId = `${this.runId}-call-${++this.calls}`;
    const startedAt = this.daemon.now();
    this.daemon.emit(
      this.sessionId,
      { type: "TOOL_CALL_START", tool_call_id: callId, tool_call_name: "spawn_agent", ...tool },
      { type: "TOOL_CALL_ARGS", tool_call_id: callId, delta: JSON.stringify(args), execution: tool.execution },
      { type: "TOOL_CALL_END", tool_call_id: callId, execution: tool.execution }
    );
    this.stage.advance(400);
    const now = this.stage.iso();
    const row = chatRow(agent.id, agent.name, 0, {
      presentation: { kind: "execution", label: "Agent", title: agent.name, owner: { kind: "session", id: this.sessionId, name: String(this.stage.world.rows.get(this.sessionId)?.name) } },
      session_type: "agent", parent_session_id: this.sessionId, parent_tool_call_id: callId, parent_run_id: this.runId, started_at: now, last_activity: now
    });
    this.stage.world.rows.set(agent.id, row);
    this.daemon.emitGlobal({ type: "session_created", session: row });
    const child = this.stage.admit(agent.id, { message_id: `task:${agent.id}`, client_id: `task:${agent.id}`, content: agent.task });
    const ref = `${agent.id}~ref`;
    this.daemon.emit(this.sessionId, {
      type: "TOOL_CALL_RESULT", tool_call_id: callId, name: "spawn_agent", content: `Started independent research agent [${ref}](arden:session/${ref}).`, preview: "Agent started",
      display_name: tool.display_name, kind: tool.kind, is_error: false, retryable: null, duration_ms: 400, execution: tool.execution,
      data: { child_agent: { session_id: agent.id, session_ref: ref, run_id: child.runId, status: "running", mode: "research" } }
    });
    this.rows.push(assistantStep(id, toolCallRow(callId, "spawn_agent", args, 400, startedAt), startedAt), toolRow(callId, startedAt + 400, "Agent started"));
    this.stage.advance(600);
    return child;
  }

  report(text: string): Run {
    this.say(text);
    this.finish();
    const row = this.stage.world.rows.get(this.sessionId);
    const parent = String(row?.parent_session_id);
    const result = { session_id: this.sessionId, name: String(row?.name), content: text, preview: text };
    const delivery = `arrival:del-${this.sessionId}`;
    const sender = { from: { source: INTERACTION_SOURCE.agent, id: String(row?.public_ref ?? this.sessionId), name: String(row?.name) }, kind: INTERACTION_KIND.completion, outcome: "completed" };
    return this.stage.admit(parent, { message_id: delivery, client_id: delivery, role: ROLE.interaction, ...sender, content: "", agent_result: result }, { run: { is_meta_run: true, agent_result: result, interaction: { ...sender, content: "" } } });
  }

  offerChat(target: { readonly id: string; readonly name: string; readonly purpose: string; readonly startsWith: readonly string[]; readonly prompt: string }): ChatOffer {
    const stage = this.stage;
    const world = stage.world;
    const questionId = `q-${target.id}`;
    const args = { prompt: target.prompt, detail: null, focus_target: { kind: "create", name: target.name, purpose: target.purpose, starts_with: target.startsWith } };
    const call = this.startTool("ask_user", args);
    stage.advance(300);
    const source = world.rows.get(this.sessionId);
    const question: Json = {
      question_id: questionId, run_id: this.runId, turn_id: this.turnId, session_id: this.sessionId, destination_session_id: this.sessionId,
      context: { origin: { kind: "chat", session_id: this.sessionId, turn_id: this.turnId }, task: null },
      content: { prompt: target.prompt, detail: null, choices: [{ id: "continue_here", label: "Continue here" }, { id: "open_target", label: `Open a new chat: ${target.name}` }] },
      status: "open", resolution: null, continuation: null, focus_choice: { space_id: SPACE.key, revision: 1, status: "offered" }, permission_offer: null, continuity_revision: null, created_at: stage.iso()
    };
    const offered: Json = {
      choice_id: `fc-${target.id}`, question_id: questionId, source_session_id: this.sessionId, space_id: SPACE.key, revision: 1,
      target: { kind: "create", name: target.name }, status: "offered", decision: null, result_session_ref: null,
      created_at: stage.iso(), updated_at: stage.iso(), settled_at: null
    };
    world.questions = [question];
    world.focusChoices.set(questionId, offered);
    const changed = (revision: number, status: string) => [
      { type: "question_changed", session_id: this.sessionId, question_id: questionId, run_id: this.runId, item_id: null },
      { type: "focus_choice_changed", space_id: SPACE.key, question_id: questionId, revision, status }
    ];
    this.daemon.emitGlobal(...changed(1, "offered"));
    call.finish(300, `Asked question_id ${questionId}.`);

    const offer = new ChatOffer();
    const ref = `${target.id}~ref`;
    world.onFocusResolve = (_question, body) => {
      const now = stage.iso();
      const row = { ...chatRow(target.id, target.name, 0, { thread_source: { session_id: this.sessionId, session_ref: String(source?.public_ref) } }), started_at: now, last_activity: now };
      world.rows.set(target.id, row);
      const settled = { ...offered, revision: 2, status: "settled", decision: body.decision, result_session_ref: ref, updated_at: now, settled_at: now };
      world.focusChoices.set(questionId, settled);
      world.questions = [{ ...question, status: "resolved", resolution: { client_id: String(body.client_id), answer: { kind: "choice", choice_id: String(body.decision) }, resolved_at: now }, focus_choice: { space_id: SPACE.key, revision: 2, status: "settled" } }];
      this.daemon.emitGlobal({ type: "session_created", session: row });
      setTimeout(() => {
        this.daemon.emitGlobal(...changed(2, "settled"));
        const kickoff = "Start this chat from the thread it continues.";
        offer.opened(stage.admit(target.id, {
          message_id: `thread:${target.id}`, client_id: `thread:${target.id}`, content: kickoff,
          role: ROLE.interaction, kind: INTERACTION_KIND.instruction, from: { source: INTERACTION_SOURCE.harness, id: "thread" }, to: { source: INTERACTION_SOURCE.agent, id: target.id }
        }, { run: { interaction: { kind: INTERACTION_KIND.instruction, from: { source: INTERACTION_SOURCE.harness, id: "thread" }, to: { source: INTERACTION_SOURCE.agent, id: target.id }, content: kickoff } } }));
      }, 0);
      return { choice: settled, session_ref: ref, created: true };
    };
    return offer;
  }
}

export class ChatOffer {
  readonly door = "[data-focus-door]";
  private run: Run | undefined;
  opened(run: Run): void {
    this.run = run;
  }
  get chat(): Run {
    if (!this.run) throw new Error("the offer was not taken");
    return this.run;
  }
}
