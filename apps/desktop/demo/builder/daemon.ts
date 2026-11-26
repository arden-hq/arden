import { ROLE } from "@arden-hq/std/message-vocabulary";
import { decodeSourceTitle, type SourceMetadata } from "@arden-hq/protocol/source-titles";
import { decodeServerEvent } from "@arden-hq/protocol";
import { automationDecoders } from "@arden-hq/protocol/automations";
import { chatDecoders } from "@arden-hq/protocol/chat";
import { configDecoders } from "@arden-hq/protocol/config";
import { computerDecoders } from "@arden-hq/protocol/computer";
import { spaceDecoders, type Space, type SpacesOverview, type SpaceMarkLook } from "@arden-hq/protocol/spaces";
import { spaceContinuityDecoders } from "@arden-hq/protocol/spaces/continuity";
import { taskProposalDecoders } from "@arden-hq/protocol/proposals";
import { workDecoders } from "@arden-hq/protocol/spaces/work";
import { healthDecoders } from "@arden-hq/protocol/health";
import { decodeRecordedHistory } from "@arden-hq/protocol/history";
import { inboxDecoders } from "@arden-hq/protocol/inbox";
import { embeddingDecoders } from "@arden-hq/protocol/embeddings";
import { localModelsDecoders } from "@arden-hq/protocol/local-models";
import { modelEndpointDecoders } from "@arden-hq/protocol/model-endpoints";
import { modelDecoders } from "@arden-hq/protocol/models";
import { permissionDecoders } from "@arden-hq/protocol/permissions";
import { mcpDecoders } from "@arden-hq/protocol/mcp";
import { runDecoders } from "@arden-hq/protocol/runs";
import { sessionDecoders } from "@arden-hq/protocol/sessions";
import { answerBlockDecoders } from "@arden-hq/protocol/sessions/answer-blocks";
import { focusChoiceDecoders } from "@arden-hq/protocol/sessions/focus-choices";
import { terminalDecoders } from "@arden-hq/protocol/sessions/terminals";
import { todoDecoders } from "@arden-hq/protocol/sessions/todos";
import { limitSettingsDecoders } from "@arden-hq/protocol/settings";
import { skillDecoders } from "@arden-hq/protocol/skills";
import { scriptDecoders, type ScriptDetail } from "@arden-hq/protocol/workflows";
import { toolDecoders } from "@arden-hq/protocol/tools";
import { wikiDecoders } from "@arden-hq/protocol/wiki";
import { visualizationDecoders } from "@arden-hq/protocol/visualizations";
import { browserScopeDecoder } from "@arden-hq/protocol/browser-scope";
import type { ServiceLifecycleState } from "@/lib/desktop/serviceLifecycle";
import { reply, type DaemonStreamPayload, type TestDesktop } from "../setup/desktop";
import { spaceDetail, spaceRecord, spaceSummary } from "../setup/fixtures";
import type { SpaceTask } from "@arden-hq/protocol/spaces/work";
import { CHATS, MAIN, SPACE, iso, type Json, MODEL, TASKS } from "./world";

export interface World {
  readonly liveSpaces: Set<string>;
  extraSpaces: { readonly key: string; readonly title: string }[];
  pinnedSpaces: string[];
  readonly spaceMarks: Map<string, SpaceMarkLook>;
  spaceInstructions: string | null;
  tasks: SpaceTask[];
  readonly rows: Map<string, Json>;
  spaceProposals: Json[];
  questions: Json[];
  automations: Json[];
  automationRuns: Json[];
  work: { results: Json[]; events: Json[]; runs: Json[]; attachments: Json[] };
  readonly focusChoices: Map<string, Json>;
  capture: (body: Json) => Promise<Json>;
  onMessage: (body: Json) => Json;
  onBranch: (sourceSessionId: string, body: Json) => Json;
  onFocusResolve: (questionId: string, body: Json) => Json;
  serviceReady: boolean;
  readonly slowHistory: Map<string, number>;
  readonly taskHistory: Map<string, Json[]>;
  readonly scripts: Map<string, ScriptDetail>;
  sourceTitles: SourceMetadata[];
}

interface SessionLog {
  seq: number;
  checkpoint: number;
  readonly committed: Json[];
  run: { readonly run_id: string; readonly turn_id: string; readonly started_at: string } | undefined;
  active: Json[];
}

type UpdateStatus = Awaited<ReturnType<Window["ardenDesktop"]["update"]["status"]>>;

interface Route {
  readonly method: string;
  readonly path: RegExp;
  readonly serve: (path: string, body: Json) => unknown;
  readonly decode: (value: unknown) => unknown;
}

const isRecord = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const isConversationCall = (call: Json): boolean =>
  call.execution === "runtime" && call.presentation === "conversation";
const hasReasoning = (row: Json): boolean =>
  (typeof row.reasoning_content === "string" && row.reasoning_content.length > 0) ||
  (Array.isArray(row.output_parts) &&
    row.output_parts.some((part) => isRecord(part) && part.type === "reasoning"));
const query = (path: string) => new URL(path, "http://daemon").searchParams;
const part = (path: string, index: number) => path.split("/")[index] ?? "";
const EMPTY_WORK = { items: [], events: [], comments: [], attachments: [], runs: [], results: [], approvals: [], next_cursor: null };
const READY: ServiceLifecycleState = { revision: 1, status: "ready", reason: null, detail: null, restartAttempt: 0, suspended: false, migration: null };

function pinnedIds(body: Json): string[] {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return [];
  const ids = body["space_ids"];
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
}

export class Daemon {
  readonly problems: string[] = [];
  readonly world: World = {
    liveSpaces: new Set(),
    extraSpaces: [{ key: "work", title: "Work" }, { key: "health", title: "Health" }],
    pinnedSpaces: [],
    spaceMarks: new Map(),
    spaceInstructions: SPACE.instructions,
    tasks: TASKS.map((task) => ({ ...task })),
    rows: new Map(CHATS.map((row) => [String(row.session_id), { ...row }])),
    spaceProposals: [],
    questions: [],
    automations: [],
    automationRuns: [],
    work: { results: [], events: [], runs: [], attachments: [] },
    focusChoices: new Map(),
    capture: () => Promise.resolve({}),
    onMessage: () => ({}),
    onBranch: () => ({}),
    onFocusResolve: () => ({}),
    serviceReady: true,
    slowHistory: new Map(),
    taskHistory: new Map(),
    scripts: new Map(),
    sourceTitles: []
  };

  private readonly sessions = new Map<string, SessionLog>();
  private readonly connections = new Map<string, string>();
  private connectionCount = 0;
  private readonly listeners = new Set<(payload: DaemonStreamPayload) => void>();
  private automationConnection: string | undefined;
  private automationSeq = 0;
  private service: ServiceLifecycleState = READY;
  private readonly serviceListeners = new Set<(state: ServiceLifecycleState) => void>();
  private update: UpdateStatus = { state: { kind: "current", version: "1.1.3" }, row: updateRow("Arden 1.1.3 is up to date") };
  private readonly updateListeners = new Set<(status: UpdateStatus) => void>();
  private onUpdateAct: () => void = () => undefined;
  private readonly presentListeners = new Set<(value: unknown) => void>();
  private readonly openChatListeners = new Set<(sessionId: unknown) => void>();
  private readonly keepalive: ReturnType<typeof setInterval>;

  constructor(start: Date, private readonly setTime: (now?: Date) => void) {
    this.setTime(start);
    this.keepalive = setInterval(() => {
      if (!this.world.serviceReady) return;
      for (const [connection, sid] of this.connections) {
        const seq = this.log(sid).seq;
        this.deliver({ connectionId: connection, events: [{ type: "stream_keepalive", session_id: sid, seq, latest_seq: seq }] });
      }
      if (this.automationConnection !== undefined)
        this.deliver({ connectionId: this.automationConnection, events: [{ type: "stream_keepalive", seq: this.automationSeq, latest_seq: this.automationSeq }] });
    }, 2000);
  }

  dispose(): void {
    clearInterval(this.keepalive);
    this.setTime();
  }

  now(): number {
    return Date.now();
  }
  iso(): string {
    return iso(Date.now());
  }
  advance(ms: number): void {
    this.setTime(new Date(Date.now() + ms));
  }

  log(id: string): SessionLog {
    let log = this.sessions.get(id);
    if (!log) this.sessions.set(id, (log = { seq: 1, checkpoint: 1, committed: [], run: undefined, active: [] }));
    return log;
  }

  emit(id: string, ...events: Json[]): void {
    const log = this.log(id);
    for (const raw of events) {
      log.seq += 1;
      const event = { ...raw, session_id: id, seq: log.seq, timestamp: this.now() };
      this.check(`event ${String(raw.type)}`, chatDecoders.event, event);
      if (raw.type !== "transcript_changed") log.active.push(event);
      for (const [connection, sid] of this.connections) if (sid === id) this.deliver({ connectionId: connection, events: [event] });
    }
  }

  checkpoint(id: string): void {
    const log = this.log(id);
    log.checkpoint = log.seq;
    log.active = [];
  }

  emitGlobal(...events: Json[]): void {
    for (const raw of events) {
      this.automationSeq += 1;
      const event = { ...raw, seq: this.automationSeq, timestamp: this.now() };
      this.check(`global ${String(raw.type)}`, decodeServerEvent, event);
      if (this.automationConnection !== undefined) this.deliver({ connectionId: this.automationConnection, events: [event] });
    }
  }

  activity(id: string, patch: Json = {}): void {
    const row = { ...this.world.rows.get(id), ...patch, last_activity: this.iso() };
    this.world.rows.set(id, row);
    this.emitGlobal({ type: "session_activity", session: row });
  }

  admit(sid: string, runId: string, assistantId: string, user: Json, opts: { announce?: boolean; run?: Json } = {}): string {
    const log = this.log(sid);
    const turnId = String(user.message_id);
    log.committed.push({ role: ROLE.user, ...user, turn_id: turnId, seq: log.committed.length + 1, created_at: this.iso() });
    log.run = { run_id: runId, turn_id: turnId, started_at: this.iso() };
    this.emit(
      sid,
      { type: "RUN_STARTED", run_id: runId, turn_id: turnId, ...opts.run },
      { type: "TEXT_MESSAGE_START", message_id: assistantId, role: "assistant" },
      ...(opts.announce ? [{ type: "transcript_changed" }] : [])
    );
    this.checkpoint(sid);
    this.activity(sid, { run_status: "running", active_run_id: runId, active_turn_id: turnId, is_active: true, message_count: log.committed.length });
    return turnId;
  }

  private spacesOverview(): SpacesOverview {
    const main = spaceSummary({ key: MAIN.key, title: MAIN.title, kind: "main", live: this.world.liveSpaces.has(MAIN.key), mark: this.world.spaceMarks.get(MAIN.key) ?? null, updated_at: this.iso() });
    const all = [SPACE, ...this.world.extraSpaces].map((space) =>
      spaceSummary({ key: space.key, title: space.title, live: this.world.liveSpaces.has(space.key), mark: this.world.spaceMarks.get(space.key) ?? null, updated_at: this.iso() })
    );
    const pinned = this.world.pinnedSpaces.flatMap((key) => all.filter((space) => space.key === key));
    const rest = all.filter((space) => !this.world.pinnedSpaces.includes(space.key));
    return { spaces: [main, ...pinned.map((space) => ({ ...space, pinned: true })), ...rest], unseen: [], brief: { done: [], in_progress: [] } };
  }
  private spaceRecordOf(key: string): Space {
    if (key === MAIN.key) return spaceRecord({ space_id: MAIN.key, name: MAIN.title, kind: "main", instructions: "Everything that has no Space of its own.", created_at: iso(0), updated_at: iso(0) });
    if (key === SPACE.key) return spaceRecord({ space_id: SPACE.key, name: SPACE.title, instructions: this.world.spaceInstructions, instructions_source: "manual", created_at: iso(0), updated_at: iso(0) });
    return spaceRecord({ space_id: key, name: this.world.extraSpaces.find((space) => space.key === key)?.title ?? key, created_at: iso(0), updated_at: iso(0) });
  }
  private patchSpace(key: string, body: Json): Space {
    const sent = isRecord(body) && Object.hasOwn(body, "mark");
    const mark = sent ? (body["mark"] ?? null) : (this.world.spaceMarks.get(key) ?? null);
    const space = spaceDecoders.space({ ...this.spaceRecordOf(key), updated_at: this.iso(), mark });
    if (space.mark === null) this.world.spaceMarks.delete(key);
    else this.world.spaceMarks.set(key, space.mark);
    return space;
  }
  commit(sid: string, rows: readonly Json[]): void {
    const log = this.log(sid);
    const turn = log.run?.turn_id;
    for (const row of rows) log.committed.push({ ...row, turn_id: turn, seq: log.committed.length + 1 });
  }

  finishRun(sid: string, rows: readonly Json[]): void {
    const log = this.log(sid);
    const run = log.run;
    if (!run) return void this.problems.push(`finishRun without a run in ${sid}`);
    this.emit(sid, { type: "RUN_FINISHED", run_id: run.run_id, turn_id: run.turn_id, usage: { prompt: 41_200, completion: 380, total: 41_580 }, context_input_tokens: 41_200, message_count: log.committed.length + rows.length });
    this.commit(sid, rows);
    log.run = undefined;
    this.checkpoint(sid);
    this.activity(sid, { run_status: "completed", active_run_id: null, active_turn_id: null, is_active: false, message_count: log.committed.length });
  }

  setService(status: ServiceLifecycleState["status"]): void {
    this.service = { ...this.service, revision: this.service.revision + 1, status };
    for (const listener of [...this.serviceListeners]) listener(this.service);
  }

  setUpdate(status: UpdateStatus): void {
    this.update = status;
    for (const listener of [...this.updateListeners]) listener(status);
  }

  whenUpdateActs(act: () => void): void {
    this.onUpdateAct = act;
  }

  dropStreams(reason: string): void {
    for (const connection of [...this.connections.keys()]) this.deliver({ connectionId: connection, events: [], closed: true, reason });
  }

  present(value: unknown): void {
    for (const listener of [...this.presentListeners]) listener(value);
  }

  desktop(): TestDesktop {
    return {
      api: {
        request: async (request) => {
          const method = request.method ?? "GET";
          const route = this.routes.find((r) => r.method === method && r.path.test(request.path));
          if (!route) {
            this.problems.push(`UNROUTED ${method} ${request.path}`);
            return reply({});
          }
          const parsed: unknown = typeof request.body === "string" ? JSON.parse(request.body) : {};
          const value = route.serve(request.path, isRecord(parsed) ? parsed : {});
          const settled = value instanceof Promise ? await value : value;
          this.check(`${method} ${request.path}`, route.decode, settled);
          return reply(settled);
        }

      },
      events: {
        connectSession: async (sessionId) => {
          const id = `conn-${++this.connectionCount}`;
          this.connections.set(id, sessionId);
          setTimeout(() => {
            if (!this.connections.has(id)) return;
            const seq = this.log(sessionId).seq;
            this.deliver({ connectionId: id, events: [this.snapshot(sessionId), { type: "stream_live", session_id: sessionId, seq, caught_up_through: seq }] });
          }, this.world.slowHistory.get(sessionId) ?? 0);
          return id;
        },
        connectAutomation: async () => {
          const id = `global-${++this.connectionCount}`;
          this.automationConnection = id;
          setTimeout(() => this.deliver({ connectionId: id, events: [], connected: true }), 0);
          return id;
        },
        disconnect: async (id) => {
          this.connections.delete(id);
          if (this.automationConnection === id) this.automationConnection = undefined;
        },
        onData: (listener) => {
          this.listeners.add(listener);
          return () => void this.listeners.delete(listener);
        }
      },
      service: {
        state: async () => this.service,
        onState: (listener) => {
          this.serviceListeners.add(listener);
          return () => void this.serviceListeners.delete(listener);
        },
        onProviderChange: () => () => undefined,
        ready: async () => true,
        about: async () => ({ version: "1.1.3", system: "macOS 27.0 (Apple M3)" }),
        onReportProblem: () => () => undefined
      },
      update: {
        status: async () => this.update,
        act: async () => this.onUpdateAct(),
        onStatus: (listener) => {
          this.updateListeners.add(listener);
          return () => void this.updateListeners.delete(listener);
        },
        onNotice: () => () => undefined,
        releaseHistory: async () => [],
        setAutomatic: async () => undefined
      },
      window: { isFullScreen: async () => false, onFullScreenChange: () => () => undefined, syncZoom: async () => 1 },
      browser: {
        state: async () => ({ available: false, visible: false, bounds: { x: 0, y: 0, width: 0, height: 0 }, active_session_ref: null, tabs: [], all_tabs: [] }),
        setContext: async () => true,
        setPlacements: () => undefined,
        setPreviewTab: () => undefined,
        onPreviewFrame: () => () => undefined,
        onChord: () => () => undefined,
        onState: () => () => undefined,
        onPointer: () => () => undefined,
        setCursorTheme: () => undefined
      },
      links: { setOpenBehavior: async (behavior) => behavior },
      contextMenu: { describe: () => undefined, onCommand: () => () => undefined },
      quickCapture: { setShortcut: async () => true },
      dock: {
        setChats: () => undefined,
        onNewChat: () => () => undefined,
        onOpenChat: (listener) => {
          this.openChatListeners.add(listener);
          return () => void this.openChatListeners.delete(listener);
        }
      },
      go: { setSpaces: () => undefined, onNavigate: () => () => undefined },
      notch: {
        setHit: () => undefined,
        tick: () => undefined,
        setTyping: async () => undefined,
        inFront: async () => false,
        setShown: async () => undefined,
        openChat: async () => undefined,
        onGeometry: () => () => undefined,
        onCancel: () => () => undefined
      },
      handNote: {
        onPresent: (listener) => {
          this.presentListeners.add(listener);
          return () => void this.presentListeners.delete(listener);
        },
        onCancel: () => () => undefined,
        settle: async () => undefined,
        close: async () => undefined,
        openChat: async (sessionId) => {
          for (const listener of [...this.openChatListeners]) listener(sessionId);
        },
        openScreenRecording: async () => undefined
      }
    };
  }

  private deliver(payload: DaemonStreamPayload): void {
    for (const listener of [...this.listeners]) listener(payload);
  }

  private check(label: string, decode: (value: unknown) => unknown, value: unknown): void {
    try {
      decode(value);
    } catch (error) {
      this.problems.push(`INVALID ${label}: ${String(error)} ${JSON.stringify(value).slice(0, 300)}`);
    }
  }

  private runtime(id: string) {
    const log = this.log(id);
    return {
      session_id: id, latest_event_seq: log.seq, checkpoint_seq: log.checkpoint,
      active_run: log.run === undefined ? null : {
        run_id: log.run.run_id, turn_id: log.run.turn_id, status: "running", started_at: log.run.started_at,
        checkpoint_seq: log.checkpoint, latest_event_seq: log.seq, pending_approvals: [], pending_connections: []
      },
      blocking_work: log.run !== undefined, pending_approvals: [], pending_connections: []
    };
  }

  private workCalls(row: Json): Json[] {
    if (row.role !== ROLE.assistant || !Array.isArray(row.tool_calls)) return [];
    return row.tool_calls.filter(isRecord).filter((call) => !isConversationCall(call));
  }

  private turnWork(id: string, turnId: string) {
    const rows = this.log(id).committed.filter((row) => row.turn_id === turnId);
    const workCallIds = new Set(
      rows.flatMap((row) => this.workCalls(row).map((call) => String(call.id)))
    );
    const messages = rows.flatMap((row): Json[] => {
      if (row.role === ROLE.tool) return workCallIds.has(String(row.tool_call_id)) ? [row] : [];
      if (row.role !== ROLE.assistant) return [];
      const calls = this.workCalls(row);
      const parts = Array.isArray(row.output_parts)
        ? row.output_parts
            .filter(isRecord)
            .filter(
              (part) =>
                part.type === "reasoning" ||
                (part.type === "tool_call" && workCallIds.has(String(part.tool_call_id)))
            )
        : [];
      if (calls.length === 0 && parts.length === 0 && !hasReasoning(row)) return [];
      return [{ ...row, content: "", tool_calls: calls, output_parts: parts }];
    });
    return {
      turn_id: turnId,
      messages,
      page: { has_more_before: false, has_more_after: false, before: null, after: null }
    };
  }

  private conversationMessages(id: string): Json[] {
    const rows = this.log(id).committed;
    const results = new Map(
      rows
        .filter((row) => row.role === ROLE.tool && typeof row.tool_call_id === "string")
        .map((row) => [String(row.tool_call_id), row] as const)
    );
    return rows.flatMap((row): Json[] => {
      if (row.role === ROLE.tool) return [];
      if (row.role !== ROLE.assistant) return [row];
      const calls = Array.isArray(row.tool_calls)
        ? row.tool_calls
            .filter(isRecord)
            .filter(isConversationCall)
            .map((call) => {
              const result = results.get(String(call.id));
              return result === undefined
                ? call
                : {
                    ...call,
                    result: String(result.content ?? ""),
                    ...(result.data === undefined ? {} : { data: result.data })
                  };
            })
        : [];
      const callIds = new Set(calls.map((call) => String(call.id)));
      const parts = Array.isArray(row.output_parts)
        ? row.output_parts
            .filter(isRecord)
            .filter(
              (part) =>
                part.type === "text" ||
                (part.type === "tool_call" && callIds.has(String(part.tool_call_id)))
            )
        : [];
      if (!row.content && calls.length === 0 && parts.length === 0) return [];
      const projected: Json = { ...row, tool_calls: calls, output_parts: parts };
      delete projected.reasoning_content;
      return [projected];
    });
  }

  private turnShells(id: string) {
    const byTurn = new Map<string, Json[]>();
    for (const row of this.log(id).committed) {
      if (typeof row.turn_id !== "string") continue;
      byTurn.set(row.turn_id, [...(byTurn.get(row.turn_id) ?? []), row]);
    }
    return [...byTurn].map(([turnId, rows]) => {
      const calls = rows.flatMap((row) => this.workCalls(row));
      const counts = new Map<string, { name: string; display_name: string | null; count: number }>();
      for (const call of calls) {
        const name = String(call.name);
        const previous = counts.get(name);
        counts.set(name, {
          name,
          display_name: typeof call.display_name === "string" ? call.display_name : name,
          count: (previous?.count ?? 0) + 1
        });
      }
      const first = rows[0];
      const last = rows.at(-1);
      return {
        turn_id: turnId,
        message_start_seq: Number(first?.seq ?? 0),
        message_end_seq: Number(last?.seq ?? 0),
        started_at: String(first?.created_at ?? this.iso()),
        ended_at: String(last?.created_at ?? this.iso()),
        has_work: calls.length > 0 || rows.some(hasReasoning),
        has_tool_work: calls.length > 0,
        tool_calls: [...counts.values()]
      };
    });
  }

  private history(id: string) {
    const log = this.log(id);
    const messages = this.conversationMessages(id);
    const activeWork = log.run === undefined ? null : this.turnWork(id, log.run.turn_id);
    return {
      messages,
      active_work_tail: activeWork?.messages.length ? activeWork : null,
      runtime: this.runtime(id),
      page: {
        has_more_before: false,
        has_more_after: false,
        before: messages[0]?.message_id ?? null,
        after: messages.at(-1)?.message_id ?? null
      },
      context_budget: {
        model: MODEL,
        hard_limit: 272_000,
        compaction_trigger: 244_800,
        input_tokens: log.committed.length === 0 ? 0 : 41_200,
        message_count: log.committed.length
      },
      turn_shells: this.turnShells(id)
    };
  }

  private snapshot(id: string) {
    const log = this.log(id);
    return { type: "stream_snapshot", session_id: id, seq: log.seq, snapshot: { version: 1, applied_seq: log.seq, history: this.history(id), active_events: log.active.map((event) => ({ ...event, replay: true })) } };
  }

  private spaceChats() {
    return [...this.world.rows.values()].filter((row) => row.space_id === SPACE.key);
  }

  private readonly routes: readonly Route[] = [
    {
      method: "POST",
      path: /^\/browser\/scope$/,
      serve: (_path, body) => {
        const scope =
          body.kind === "space" && typeof body.spaceId === "string"
            ? { kind: "space" as const, spaceId: body.spaceId }
            : { kind: "home" as const };
        return { revision: 1, scope, sessionIds: [] };
      },
      decode: browserScopeDecoder
    },
    { method: "POST", path: /^\/source-titles$/, decode: decodeSourceTitle,
      serve: () => ({ sources: this.world.sourceTitles }) },
    { method: "GET", path: /^\/scripts\/[^/]+(\?|$)/, decode: scriptDecoders.detail,
      serve: (p) => { const detail = this.world.scripts.get(decodeURIComponent(part(p.split("?")[0] ?? p, 2))); if (!detail) throw new Error(`No script fixture: ${p}`); return detail; } },
    {
      method: "GET", path: /^\/session\/history(\?|$)/, decode: chatDecoders.history,
      serve: (p) => {
        const id = query(p).get("session_id") ?? "";
        const late = this.world.slowHistory.get(id);
        return late === undefined ? this.history(id) : new Promise((resolve) => setTimeout(() => resolve(this.history(id)), late));
      }
    },
    {
      method: "GET", path: /^\/session\/turn-work(\?|$)/, decode: chatDecoders.turnWork,
      serve: (p) => {
        const q = query(p);
        return this.turnWork(q.get("session_id") ?? "", q.get("turn_id") ?? "");
      }
    },
    {
      method: "GET", path: /^\/spaces\/work\/[^/]+\/history(\?|$)/, decode: decodeRecordedHistory,
      serve: (p) => {
        const entries = this.world.taskHistory.get(decodeURIComponent(part(p, 3))) ?? [];
        return { entries, through_version: entries.length, next_after_version: null, coverage: "from_creation" };
      }
    },
    {
      method: "GET", path: /^\/session\/turn-details(\?|$)/, decode: chatDecoders.turnDetails,
      serve: (p) => {
        const q = query(p);
        const turnId = q.get("turn_id") ?? "";
        const messages = this.log(q.get("session_id") ?? "").committed.filter((message) => message.turn_id === turnId && message.role !== ROLE.user);
        return { turn_id: turnId, messages, complete: true };
      }
    },
    { method: "POST", path: /^\/chat\/message$/, serve: (_p, body) => this.world.onMessage(body), decode: chatDecoders.receipt },
    { method: "POST", path: /^\/sessions\/[^/]+\/branch$/, serve: (p, body) => this.world.onBranch(part(p, 2), body), decode: sessionDecoders.branchResponse },
    { method: "GET", path: /^\/embeddings\/status$/, serve: () => ({ state: "idle", kept_model_id: null, unavailable_model_id: null, models: [], indexes: [] }), decode: embeddingDecoders.status },
    { method: "GET", path: /^\/computer$/, serve: () => ({ mode: "ready", foreground_allowed: false, session_id: null, application: null, target: null, operation: null, preview: null, activity: "idle" }), decode: computerDecoders.status },
    { method: "GET", path: /^\/sessions\/[^/]+\/answer-blocks$/, serve: () => ({ blocks: [] }), decode: answerBlockDecoders.states },
    { method: "GET", path: /^\/sessions\/[^/]+\/visualizations$/, serve: () => [], decode: visualizationDecoders.list },
    { method: "GET", path: /^\/spaces\/overview$/, serve: () => this.spacesOverview(), decode: spaceDecoders.overview },
    { method: "PUT", path: /^\/spaces\/pinned$/, serve: (_p, body) => { this.world.pinnedSpaces = pinnedIds(body); return this.spacesOverview(); }, decode: spaceDecoders.overview },
    { method: "PATCH", path: /^\/spaces\/[^/]+$/, serve: (p, body) => this.patchSpace(part(p, 2), body), decode: spaceDecoders.space },
    { method: "GET", path: /^\/spaces$/, serve: () => ({ spaces: [this.spaceRecordOf(MAIN.key), this.spaceRecordOf(SPACE.key)] }), decode: spaceDecoders.list },
    {
      method: "GET", path: /^\/spaces\/[^/]+$/, decode: spaceDecoders.detail,
      serve: (p) => part(p, 2) === MAIN.key ? spaceDetail({ key: MAIN.key, title: MAIN.title, conversation_session_id: MAIN.conversation }) : part(p, 2) !== SPACE.key ? spaceDetail({ key: part(p, 2), title: this.world.extraSpaces.find((space) => space.key === part(p, 2))?.title ?? part(p, 2) }) : spaceDetail({
        key: SPACE.key, title: SPACE.title, instructions: this.world.spaceInstructions, conversation_session_id: SPACE.conversation,
        sessions: this.spaceChats().map((row) => ({ session_id: String(row.session_id), name: typeof row.name === "string" ? row.name : null, last_activity: String(row.last_activity), summary: typeof row.summary === "string" ? row.summary : null })),
        work: { results: [], work_items: this.world.tasks.filter((task) => task.space_id === SPACE.key), events: [], comments: [], attachments: [] }
      })
    },
    {
      method: "GET", path: /^\/proposals\?/, decode: taskProposalDecoders.list,
      serve: (p) => ({ proposals: this.world.spaceProposals.filter((proposal) => proposal.space_id === query(p).get("space_id")) })
    },
    { method: "GET", path: /^\/spaces\/[^/]+\/focus-choices\/[^/]+$/, serve: (p) => this.world.focusChoices.get(part(p, 4)), decode: focusChoiceDecoders.choice },
    { method: "POST", path: /^\/spaces\/[^/]+\/focus-choices\/[^/]+\/resolve$/, serve: (p, body) => this.world.onFocusResolve(part(p, 4), body), decode: focusChoiceDecoders.resolve },
    {
      method: "GET", path: /^\/chat\/questions/, decode: runDecoders.questions,
      serve: (p) => {
        const q = query(p);
        const sid = q.get("session_id");
        const space = q.get("space_id");
        const rows = this.world.questions.filter((question) =>
          (sid === null || question.session_id === sid) &&
          (space === null || this.world.rows.get(String(question.session_id))?.space_id === space) &&
          (q.get("state") === "all" || question.status === "open"));
        return { questions: rows, next_cursor: null };
      }
    },
    { method: "POST", path: /^\/captures$/, serve: (_p, body) => this.world.capture(body), decode: sessionDecoders.capture },
    {
      method: "GET", path: /^\/spaces\/work\/all/, decode: workDecoders.page,
      serve: (p) => {
        const q = query(p);
        const sid = q.get("session_id");
        const item = q.get("item_id");
        const items = this.world.tasks.filter((task) =>
          (item === null || task.item_id === item) &&
          (sid === null || task.sources.some((source) => source.kind === "chat" && source.session_id === sid)));
        const ids = new Set(items.map((task) => task.item_id));
        const pick = (rows: Json[]) => rows.filter((row) => typeof row.item_id === "string" && ids.has(row.item_id));
        const work = this.world.work;
        return { ...EMPTY_WORK, items, results: pick(work.results), events: pick(work.events), runs: pick(work.runs), attachments: pick(work.attachments) };
      }
    },
    { method: "GET", path: /^\/automations$/, serve: () => ({ automations: this.world.automations }), decode: automationDecoders.list },
    { method: "GET", path: /^\/automations\/event-catalog$/, serve: () => ({ events: [] }), decode: automationDecoders.eventCatalog },
    { method: "GET", path: /^\/automations\/[^/]+\/runs/, serve: () => ({ runs: this.world.automationRuns }), decode: automationDecoders.runs },
    {
      method: "GET", path: /^\/chat\/runs\/status$/, decode: chatDecoders.runsStatus,
      serve: () => {
        const active = [...this.sessions.entries()].flatMap(([sid, log]) => log.run === undefined ? [] : [{
          run_id: log.run.run_id, turn_id: log.run.turn_id, session_id: sid, status: "running", created_at: log.run.started_at, updated_at: this.iso(),
          age_seconds: Math.max(0, Math.round((this.now() - Date.parse(log.run.started_at)) / 1000)), idle_seconds: 0, message_count: log.committed.length,
          pending_injections: 0, approvals_pending: 0
        }]);
        return { observed_at: this.iso(), total_retained: active.length, active_runs: active };
      }
    },
    {
      method: "GET", path: /^\/chat\/runs\/[^/]+\/progress$/, decode: runDecoders.progress,
      serve: (p) => {
        const runId = part(p, 3);
        const entry = [...this.sessions.entries()].find(([, log]) => log.run?.run_id === runId);
        return { run_id: runId, session_id: entry?.[0] ?? "unknown", status: entry ? "running" : "completed", started_at: entry?.[1].run?.started_at ?? this.iso(), through_sequence: entry?.[1].seq ?? 0, trace_removed: false, active_tools: [] };
      }
    },
    {
      method: "GET", path: /^\/chat\/runs\/[^/]+$/, decode: runDecoders.detail,
      serve: (p) => {
        const runId = part(p, 3);
        const row = [...this.world.rows.values()].find((r) => r.active_run_id === runId || `run-${String(r.session_id)}` === runId);
        const live = row?.run_status === "running";
        return { version: 1, run_id: runId, session_id: String(row?.session_id ?? "unknown"), turn_id: `turn-${runId}`, status: live ? "running" : "completed", started_at: String(row?.started_at ?? this.iso()), updated_at: this.iso(), ended_at: live ? null : this.iso(), stop_reason: null, last_event_sequence: null, model_id: MODEL, reasoning_effort: "low", client_id: null, result: null, late_result_at: null, error: null };
      }
    },
    { method: "GET", path: /^\/spaces\/[^/]+\/continuity\/state$/, serve: () => ({ seen: { state_version: 1, seen_through: { arrivals_through: 0, question_changes_through: 0 }, acknowledged_at: null } }), decode: spaceContinuityDecoders.state },
    {
      method: "GET", path: /^\/sessions\?/, decode: sessionDecoders.listResponse,
      serve: (p) => {
        const q = query(p);
        const ids = q.get("session_ids")?.split(",");
        const parents = q.get("parent_session_ids")?.split(",");
        const ref = q.get("session_ref");
        const scope = q.get("scope");
        const rows = [...this.world.rows.values()]
          .sort((a, b) => String(b.started_at).localeCompare(String(a.started_at)))
          .filter((row) => (scope === "agent" ? row.session_type === "agent" : scope === "all" || row.session_type !== "agent"))
          .filter((row) => ids === undefined || ids.includes(String(row.session_id)))
          .filter((row) => parents === undefined || parents.includes(String(row.parent_session_id)))
          .filter((row) => ref === null || row.public_ref === ref)
          .filter((row) => q.get("live") !== "true" || row.run_status === "running");
        return { sessions: rows, next_cursor: null };
      }
    },
    { method: "GET", path: /^\/usage\/limits$/, serve: () => ({ plans: [] }), decode: runDecoders.planLimits },
    { method: "GET", path: /^\/settings\/limits$/, serve: () => ({ arden_limit_percent: null, background_limit_percent: 70, keep_going_until: null, automation_limits: {} }), decode: limitSettingsDecoders.settings },
    { method: "GET", path: /^\/permissions\/sessions\//, serve: () => ({ kind: "chat", approval_mode: "ask" }), decode: permissionDecoders.session },
    { method: "GET", path: /^\/sessions\/[^/]+\/terminals$/, serve: () => ({ terminals: [] }), decode: terminalDecoders.list },
    { method: "POST", path: /^\/sessions\/[^/]+\/read$/, serve: (p) => ({ session_id: part(p, 2), has_unread: false }), decode: chatDecoders.read },
    { method: "POST", path: /^\/owner\/presence$/, serve: () => ({ ok: true }), decode: runDecoders.ownerPresence },
    { method: "GET", path: /^\/inbox$/, serve: () => ({ generated_at: this.iso(), count: 0, unread_count: 0, total_items: 0, truncated: false, groups: [] }), decode: inboxDecoders.view },
    {
      method: "GET",
      path: /^\/tools$/,
      serve: () => ({
        tools: [],
        unlisted: {
          email_send: { mail: "send" },
          automation_create: { card: "automation", result: "automation_created", refresh: "automations" },
          calendar_create_event: { card: "calendar" },
          calendar_edit_event: { card: "calendar" },
          calendar_delete_event: { card: "calendar" },
          calendar_respond: { card: "calendar" }
        }
      }),
      decode: toolDecoders.catalog
    },
    { method: "GET", path: /^\/skills$/, serve: () => ({ skills: [] }), decode: skillDecoders.list },
    { method: "GET", path: /^\/health$/, serve: () => ({ status: "ok", version: "1.1.3", has_providers: true }), decode: healthDecoders.status },
    {
      method: "GET", path: /^\/config$/, decode: configDecoders.settings,
      serve: () => ({
        chat_model: MODEL, reasoning_effort: "low", reasoning_efforts: ["low", "medium", "high"], model_reasoning_efforts: { [MODEL]: "low" },
        model_roles: { background: { model: null, reasoning_effort: null }, helper: { model: null, reasoning_effort: null } }, at_defaults: { chat: false, roles: false }
      })
    },
    { method: "GET", path: /^\/models$/, serve: () => ({ models: [MODEL], names: { [MODEL]: "GPT-6.1-Sol" }, groups: [{ provider: "openai", label: "OpenAI", models: [MODEL] }], reasoning_efforts: { [MODEL]: ["low", "medium", "high"] } }), decode: modelDecoders.catalog },
    { method: "GET", path: /^\/sessions\/[^/]+\/todo$/, serve: () => null, decode: todoDecoders.response },
    { method: "GET", path: /^\/sessions\/[^/]+\/queue$/, serve: (p) => ({ session_id: part(p, 2), messages: [] }), decode: chatDecoders.queue },
    { method: "GET", path: /^\/admin\/wiki\/pages/, serve: () => ({ repository_head: null, pages: [], next_cursor: null }), decode: wikiDecoders.pages },
    { method: "GET", path: /^\/mcp\/offers\/[^/]+$/, serve: () => ({ offers: [] }), decode: mcpDecoders.offers },
    { method: "GET", path: /^\/mcp\/servers$/, serve: () => ({ servers: [] }), decode: mcpDecoders.list },
    { method: "GET", path: /^\/permissions\/rules$/, serve: () => ({ rules: [] }), decode: permissionDecoders.rules },
    { method: "GET", path: /^\/permissions\/rules\/spaces\/[^/]+$/, serve: () => ({ rules: [] }), decode: permissionDecoders.rules },
    { method: "GET", path: /^\/permissions\/default-mode$/, serve: () => ({ approval_mode: "ask" }), decode: permissionDecoders.defaultMode },
    { method: "GET", path: /^\/local-models$/, serve: () => ({ models: [], free_bytes: null, runtime: { state: "stopped" } }), decode: localModelsDecoders.status },
    { method: "GET", path: /^\/model-endpoints$/, serve: () => ({ search: null, decision: null }), decode: modelEndpointDecoders.endpoints },
    { method: "GET", path: /^\/decisions\/status$/, serve: () => ({ source: "off", backend: { state: "off" }, sites: [] }), decode: modelEndpointDecoders.decisionStatus }
  ];
}

export function updateRow(label: string, rest: Partial<UpdateStatus["row"]> = {}): UpdateStatus["row"] {
  return { label, icon: "refresh", trailing: undefined, trailingAction: false, busy: false, attention: false, enabled: true, action: "none", title: undefined, ...rest };
}
