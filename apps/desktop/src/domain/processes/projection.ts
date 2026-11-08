import type { MonitoredProcess } from "@arden-hq/protocol/processes";

export interface ProcessSort {
  readonly column: "cpu" | "memory";
  readonly direction: "ascending" | "descending";
}
export interface ProcessGroup {
  readonly id: string;
  readonly name: string;
  readonly kind: "chat" | "shared";
  readonly processes: readonly MonitoredProcess[];
  readonly cpu: number | undefined;
  readonly memory: number;
}

export function processTotals(processes: readonly MonitoredProcess[]): {
  cpu: number | undefined;
  memory: number;
} {
  return {
    cpu: processes.some((row) => row.cpu_percent === null)
      ? undefined
      : processes.reduce((total, row) => total + (row.cpu_percent ?? 0), 0),
    memory: processes.reduce((total, row) => total + row.memory_bytes, 0)
  };
}
export function processRows({
  processes,
  query,
  sort
}: {
  readonly processes: readonly MonitoredProcess[];
  readonly query: string;
  readonly sort: ProcessSort;
}): MonitoredProcess[] {
  const term = query.trim().toLocaleLowerCase();
  return processes
    .filter((row) => {
      const command = row.owner.kind === "command" ? row.owner.command : "";
      return `${row.name} ${row.owner.name} ${command}`.toLocaleLowerCase().includes(term);
    })
    .sort((left, right) => {
      const a = sort.column === "cpu" ? left.cpu_percent : left.memory_bytes;
      const b = sort.column === "cpu" ? right.cpu_percent : right.memory_bytes;
      if (a === null) return b === null ? left.key.localeCompare(right.key) : 1;
      if (b === null) return -1;
      const difference = sort.direction === "descending" ? b - a : a - b;
      return difference || left.key.localeCompare(right.key);
    });
}
export function processGroups({
  processes,
  sort
}: {
  readonly processes: readonly MonitoredProcess[];
  readonly sort: ProcessSort;
}): ProcessGroup[] {
  const groups = new Map<
    string,
    { name: string; kind: "chat" | "shared"; processes: MonitoredProcess[] }
  >();
  for (const row of processes) {
    const shared = row.owner.kind === "shared";
    const id =
      row.owner.kind === "shared" ? `shared:${row.owner.name}` : `chat:${row.owner.session_id}`;
    const group = groups.get(id) ?? {
      name: row.owner.name,
      kind: shared ? "shared" : "chat",
      processes: []
    };
    group.processes.push(row);
    groups.set(id, group);
  }
  return [...groups]
    .map(([id, group]) => ({ id, ...group, ...processTotals(group.processes) }))
    .sort((a, b) => {
      const left = sort.column === "cpu" ? a.cpu : a.memory;
      const right = sort.column === "cpu" ? b.cpu : b.memory;
      if (left === undefined) return right === undefined ? a.id.localeCompare(b.id) : 1;
      if (right === undefined) return -1;
      return (
        (sort.direction === "descending" ? right - left : left - right) || a.id.localeCompare(b.id)
      );
    });
}
