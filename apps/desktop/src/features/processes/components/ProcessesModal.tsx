import { EmptyMessage } from "@/components/layout/EmptyMessage";
import { useMutationState } from "@/hooks/useMutationState";
import { attempt } from "@arden-hq/std/attempt";
import { ICON } from "@/lib/theme/icons";
import { Toolbar } from "@/components/ui/Toolbar";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type {
  MonitoredProcess,
  ProcessSnapshot,
  ProcessOutput
} from "@arden-hq/protocol/processes";
import { PageModal } from "@/components/ui/PageModal";
import { ProcessTable, ProcessRowGroup } from "@/components/layout/ProcessTable";
import { SurfaceHead } from "@/components/layout/Layout";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { Button } from "@/components/ui/Button";
import { useScrollFade } from "@/components/ui/scrollFade";
import { ChevronRight, Terminal } from "@/components/icons";
import { useProcessesStore } from "@/stores/processes";
import { readProcesses, readProcessOutput, stopProcess } from "@/api/processes";
import { useVisibilityPoll } from "@/hooks/useVisibilityPoll";
import { navigateToSession } from "@/actions/navigation";
import { ListRow, ROW_LIST } from "@/components/ui/ListRow";
import { userErrorText } from "@/lib/format/userErrorText";
import {
  processRows,
  processGroups,
  processTotals,
  type ProcessSort
} from "@/domain/processes/projection";
import "./processes.css";
import { InlineError } from "@/components/ui/InlineError";

type SnapshotState =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly snapshot: ProcessSnapshot }
  | { readonly kind: "error"; readonly message: string };
const POLL_MS = 2000;

export function ProcessesModal(): React.JSX.Element {
  const open = useProcessesStore((state) => state.open);
  return (
    <PageModal
      open={open}
      onClose={() => useProcessesStore.setState({ open: false })}
      ariaLabel="Processes"
      size="lg"
      fullHeight
    >
      {open && <ProcessesBody />}
    </PageModal>
  );
}

function ProcessesBody(): React.JSX.Element {
  const [state, setState] = useState<SnapshotState>({ kind: "loading" });
  const [query, setQuery] = useState("");
  const [view, setView] = useState<"work" | "process">("work");
  const [sort, setSort] = useState<ProcessSort>({ column: "cpu", direction: "descending" });
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [selection, setSelection] = useState<MonitoredProcess>();
  const { busy: stopping, error: actionError, runAs } = useMutationState();
  const alive = useRef(true);
  const pending = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const refresh = async () => {
    if (pending.current) return;
    pending.current = true;
    await attempt(() => readProcesses())
      .then((snapshot) => {
        if (alive.current) setState({ kind: "ready", snapshot });
      })
      .catch((cause: unknown) => {
        if (alive.current)
          setState({ kind: "error", message: userErrorText(cause, "Couldn’t read processes.") });
      })
      .finally(() => {
        pending.current = false;
      });
  };
  useVisibilityPoll(refresh, POLL_MS);
  const snapshot = state.kind === "ready" ? state.snapshot : undefined;
  const available = snapshot?.state === "ready";
  const rows = processRows({ processes: snapshot?.processes ?? [], query, sort });
  const groups = processGroups({ processes: rows, sort });
  const totals = processTotals(snapshot?.processes ?? []);
  const current =
    selection === undefined
      ? undefined
      : snapshot?.processes.find((row) => row.key === selection.key);
  const selected = current ?? selection;
  const stop = async (row: MonitoredProcess) => {
    if (!row.can_stop || stopping) return;
    await runAs(
      row.key,
      async () => {
        await stopProcess(row.key);
        await refresh();
      },
      (cause) => userErrorText(cause, "Couldn’t stop this command. It may have already ended.")
    );
  };
  const changeSort = (column: ProcessSort["column"]) =>
    setSort((previous) => ({
      column,
      direction:
        previous.column === column && previous.direction === "descending"
          ? "ascending"
          : "descending"
    }));
  const select = (row: MonitoredProcess) =>
    setSelection((previous) => (previous?.key === row.key ? undefined : row));
  const row = (process: MonitoredProcess, child: boolean): ReactNode => (
    <ProcessRowGroup key={process.key} child={child}>
      <ListRow
        as="button"
        className={`processes-row ${child ? "processes-row--child" : ""}`}
        aria-expanded={selected?.key === process.key}
        onClick={() => select(process)}
      >
        <span className="processes-name">
          <Terminal size={ICON.SM} aria-hidden />
          <span>
            <span>{process.name}</span>
            {!child && <small>{process.owner.name}</small>}
          </span>
        </span>
        <span className="processes-number">{percent(process.cpu_percent ?? undefined)}</span>
        <span className="processes-number">{memory(process.memory_bytes)}</span>
      </ListRow>
      {selected?.key === process.key && (
        <ProcessDetail
          key={process.key}
          process={process}
          active={available && current !== undefined}
          stopping={stopping}
          onStop={() => void stop(current ?? process)}
        />
      )}
    </ProcessRowGroup>
  );
  const summary = (() => {
    if (state.kind === "loading") return "Reading processes…";
    if (!available) return "Metrics unavailable";
    return `${percent(totals.cpu)} CPU · ${memory(totals.memory)}`;
  })();
  return (
    <ProcessTable
      head={
        <SurfaceHead
          title="Processes"
          meta={summary}
          onClose={() => useProcessesStore.setState({ open: false })}
          closeLabel="Close Processes"
        />
      }
      toolbar={
        <Toolbar label="Processes" gap="lg" className="processes-toolbar">
          <Input
            size="sm"
            placeholder="Find a chat or process"
            aria-label="Find a chat or process"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <Select
            className="processes-view"
            aria-label="Group processes"
            value={view}
            onChange={setView}
            options={[
              { value: "work", label: "By work" },
              { value: "process", label: "All processes" }
            ]}
          />
        </Toolbar>
      }
      status={actionError !== null ? <InlineError>{actionError}</InlineError> : undefined}
      columns={
        <>
          <span>{view === "work" ? "Work / process" : "Process"}</span>
          {(["cpu", "memory"] as const).map((column) => (
            <button
              key={column}
              onClick={() => changeSort(column)}
              aria-label={`Sort by ${column === "cpu" ? "CPU" : "memory"}`}
              aria-pressed={sort.column === column}
            >
              {column === "cpu" ? "CPU" : "Memory"}
              {sort.column === column && (sort.direction === "descending" ? " ↓" : " ↑")}
            </button>
          ))}
        </>
      }
      grouped={view === "work"}
      footer={
        <>
          <span>
            {snapshot === undefined
              ? ""
              : `${snapshot.processes.length} processes · CPU of total machine capacity`}
          </span>
          <span>{snapshot?.host ?? ""}</span>
        </>
      }
    >
      {view === "work"
        ? groups.map((group) => (
            <section className={`processes-group ${ROW_LIST}`} key={group.id}>
              <ListRow
                as="button"
                className="processes-row processes-row--group"
                aria-expanded={expanded.has(group.id)}
                onClick={() =>
                  setExpanded((previous) => {
                    const next = new Set(previous);
                    if (next.has(group.id)) next.delete(group.id);
                    else next.add(group.id);
                    return next;
                  })
                }
              >
                <span className="processes-name">
                  <ChevronRight
                    size={ICON.SM}
                    aria-hidden
                    style={expanded.has(group.id) ? { transform: "rotate(90deg)" } : undefined}
                  />
                  <span>
                    <b>{group.name}</b>
                    <small>
                      {group.kind === "shared"
                        ? "Shared across Arden"
                        : `${group.processes.length} ${group.processes.length === 1 ? "process" : "processes"}`}
                    </small>
                  </span>
                </span>
                <span className="processes-number">{percent(group.cpu)}</span>
                <span className="processes-number">{memory(group.memory)}</span>
              </ListRow>
              {expanded.has(group.id) && group.processes.map((process) => row(process, true))}
            </section>
          ))
        : rows.map((process) => row(process, false))}
      {selected !== undefined && current === undefined && (
        <ProcessDetail
          key={selected.key}
          process={selected}
          active={false}
          stopping={false}
          onStop={() => undefined}
        />
      )}
      {rows.length === 0 && (
        <EmptyMessage
          kind="process"
          title={emptyTitle(state, available, query)}
          detail={
            <>
              {state.kind === "error"
                ? state.message
                : (snapshot?.detail ??
                  (query
                    ? "Try another chat name or command."
                    : "Commands and services started by Arden appear here."))}
            </>
          }
          actions={
            !available &&
            state.kind !== "loading" && (
              <Button variant="secondary" size="sm" onClick={() => void refresh()}>
                Retry
              </Button>
            )
          }
        />
      )}
    </ProcessTable>
  );
}

function ProcessDetail({
  process,
  active,
  stopping,
  onStop
}: {
  readonly process: MonitoredProcess;
  readonly active: boolean;
  readonly stopping: boolean;
  readonly onStop: () => void;
}): React.JSX.Element {
  const [output, setOutput] = useState<ProcessOutput>();
  const alive = useRef(true);
  const pending = useRef(false);
  const command = process.owner.kind === "command" ? process.owner : undefined;
  const sessionId = process.owner.kind === "shared" ? undefined : process.owner.session_id;
  const logRef = useRef<HTMLPreElement>(null);
  const commandRef = useRef<HTMLDivElement>(null);
  useScrollFade(commandRef, command !== undefined);
  useScrollFade(logRef, command !== undefined);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useVisibilityPoll(async () => {
    if (command === undefined || pending.current) return;
    pending.current = true;
    await attempt(() => readProcessOutput(process.key))
      .then((result) => {
        if (alive.current)
          setOutput((previous) =>
            result.state === "unavailable" && previous !== undefined ? previous : result
          );
      })
      .catch(() => {
        if (alive.current && output === undefined) setOutput({ state: "unavailable", output: "" });
      })
      .finally(() => {
        pending.current = false;
      });
  }, POLL_MS);
  return (
    <div className="processes-detail">
      <div className="processes-detail-header">
        <span>{active ? `PID ${process.pid}` : "No longer available"}</span>
        <div>
          {sessionId !== undefined && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                useProcessesStore.setState({ open: false });
                void navigateToSession(sessionId);
              }}
            >
              Open chat
            </Button>
          )}
          {command !== undefined && (
            <Button
              variant="secondary"
              size="sm"
              disabled={!active || !process.can_stop || stopping}
              onClick={onStop}
            >
              {stopping ? "Stopping…" : "Stop command"}
            </Button>
          )}
        </div>
      </div>
      {command !== undefined ? (
        <>
          <div ref={commandRef} className="processes-command">
            <code>{command.command}</code>
          </div>
          <p className="processes-detail-note">
            {command.cwd} · Stop includes this command’s child processes.
          </p>
          <pre ref={logRef} className="processes-output">
            {output?.output ||
              (output?.state === "unavailable"
                ? "Output is no longer retained."
                : "Waiting for output…")}
          </pre>
        </>
      ) : (
        <p className="processes-detail-note">
          {process.owner.kind === "browser"
            ? "Browser pages belonging to this chat. Close them in the browser to release their memory."
            : `Shared ${process.owner.name} process. Its usage is not attributed to one chat.`}
        </p>
      )}
    </div>
  );
}
function percent(value: number | undefined): string {
  return value === undefined ? "—" : `${value.toFixed(1)}%`;
}
function memory(bytes: number): string {
  return bytes >= 1024 ** 3
    ? `${(bytes / 1024 ** 3).toFixed(1)} GB`
    : `${(bytes / 1024 ** 2).toFixed(0)} MB`;
}
function emptyTitle(state: SnapshotState, available: boolean, query: string): string {
  if (state.kind === "loading") return "Reading processes…";
  if (!available) return "Couldn’t read process metrics";
  return query ? "No matching processes" : "No processes running";
}
