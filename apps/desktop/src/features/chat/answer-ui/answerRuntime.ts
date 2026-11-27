import { createElement, Fragment, use, useState } from "react";
import { useReducedMotionConfig } from "motion/react";
import { toolResultMissText } from "@arden-hq/answer-ui/tool-result";
import { ACTION_STEPS, useIsStreaming, type ComponentRenderProps } from "@openuidev/react-lang";
import { getToolResultValueApi } from "@/api/chat";
import { EASE_OUT, MOTION } from "@/lib/motion/tokens";
import { AnswerBlockHostContext, AnswerBlockSnapContext } from "./blockHost";

export function useControlsOff(): boolean {
  const host = use(AnswerBlockHostContext);
  return useIsStreaming() || host?.beingFixed === true;
}

export const asNumber = (v: unknown): number =>
  typeof v === "number" && Number.isFinite(v) ? v : Number(v);

const drawnBodies = new WeakMap<Element, string>();
const listedBody = (raw: string): string => (raw.endsWith("\n") ? raw.slice(0, -1) : raw);

export function trackDrawnBlock(element: Element | null, raw: string): void {
  if (element !== null) drawnBodies.set(element, listedBody(raw));
}

export function sameBodyBefore(element: Element, container: Element): number {
  const body = drawnBodies.get(element);
  let count = 0;
  for (const other of container.querySelectorAll("[data-answer-block]")) {
    if (other === element) break;
    if (drawnBodies.get(other) === body) count += 1;
  }
  return count;
}

export function blockOrdinal(
  bodies: readonly string[],
  raw: string,
  occurrence: number
): number | undefined {
  const body = listedBody(raw);
  let seen = 0;
  for (const [index, listed] of bodies.entries()) {
    if (listed !== body) continue;
    if (seen === occurrence) return index;
    seen += 1;
  }
  return undefined;
}

export function elementKeys(items: readonly unknown[]): readonly string[] {
  const seen = new Map<string, number>();
  return items.map((item, index) => {
    const statementId: unknown =
      typeof item === "object" && item !== null ? Reflect.get(item, "statementId") : undefined;
    const name = typeof statementId === "string" ? statementId : `#${index}`;
    const count = seen.get(name) ?? 0;
    seen.set(name, count + 1);
    return `${name}:${count}`;
  });
}

export function keyedRenderNode(
  renderNode: ComponentRenderProps["renderNode"]
): ComponentRenderProps["renderNode"] {
  return (value) => {
    if (!Array.isArray(value)) return renderNode(value);
    const items: readonly unknown[] = value;
    const keys = elementKeys(items);
    return items.map((item, index) =>
      createElement(Fragment, { key: keys[index] }, renderNode(item))
    );
  };
}

export function buttonMessage(label: string, action: unknown): string | undefined {
  let message: string | undefined;
  if (action === undefined || action === null) {
    message = label;
  } else if (typeof action === "object" && "steps" in action && Array.isArray(action.steps)) {
    for (const step of action.steps) {
      if (
        typeof step === "object" &&
        step !== null &&
        "type" in step &&
        step.type === ACTION_STEPS.ToAssistant &&
        "message" in step &&
        typeof step.message === "string"
      ) {
        message = step.message;
        break;
      }
    }
  }
  if (message === undefined) return undefined;
  const text = message.replace(/[,\s]+$/, "") + (message.trim().endsWith(",") ? "." : "");
  return text.trim() === "" ? undefined : text;
}

const BEAT = { duration: MOTION.snap, ease: EASE_OUT } as const;
const ROW_IN = { opacity: 1, height: "auto" } as const;
const ROW_OUT = { opacity: 0, height: 0 } as const;

export function useRowMotion(keys: readonly string[]): {
  readonly presence: string;
  readonly row: {
    readonly layout?: "position";
    readonly initial?: typeof ROW_OUT;
    readonly animate?: typeof ROW_IN;
    readonly exit?: typeof ROW_OUT;
    readonly transition?: typeof BEAT;
    readonly style?: { readonly overflow: "hidden" };
  };
} {
  const reduced = useReducedMotionConfig() ?? false;
  const snap = use(AnswerBlockSnapContext);
  return {
    presence: snap ? `snap:${keys.join("\u0000")}` : "beat",
    row:
      reduced || snap
        ? {}
        : {
            layout: "position" as const,
            initial: ROW_OUT,
            animate: ROW_IN,
            exit: ROW_OUT,
            transition: BEAT,
            style: { overflow: "hidden" }
          }
  };
}

interface RowKey {
  readonly first: string;
  readonly name: string;
  readonly key: string;
}

function reconcileRowKeys(previous: readonly RowKey[], cells: readonly unknown[]): RowKey[] {
  const firsts = cells.map((v) => String(v ?? ""));
  const seen = new Map<string, number>();
  const names = firsts.map((base) => {
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return n === 0 ? base : `${base}#${n}`;
  });
  const repeats = (list: readonly string[]) => new Set(list).size < list.length;
  const byPlace = repeats(firsts) || repeats(previous.map((row) => row.first));
  const kept = new Map(previous.map((row) => [row.name, row.key]));
  const present = new Set(names);
  const carried = names.map((name, i): string | undefined => {
    const before = previous[i];
    if (byPlace) return before?.key;
    const same = kept.get(name);
    if (same !== undefined) return same;
    return before !== undefined && !present.has(before.name) ? before.key : undefined;
  });
  const used = new Set(carried.filter((key) => key !== undefined));
  return names.map((name, i) => {
    let key = carried[i];
    if (key === undefined) {
      if (!used.has(name)) key = name;
      else {
        let n = 1;
        while (used.has(`${name}~${n}`)) n += 1;
        key = `${name}~${n}`;
      }
    }
    used.add(key);
    return { first: firsts[i] ?? "", name, key };
  });
}

export function useRowKeys(firsts: readonly unknown[]): readonly string[] {
  const [rows, setRows] = useState(() => reconcileRowKeys([], firsts));
  const changed =
    rows.length !== firsts.length || rows.some((row, i) => row.first !== String(firsts[i] ?? ""));
  const next = changed ? reconcileRowKeys(rows, firsts) : rows;
  if (changed) setRows(next);
  return next.map((row) => row.key);
}

export type SortDirection = "ascending" | "descending";
const NUMBER = /^([+\-−]?)\s*[$€£¥]?\s*([+\-−]?)(\d[\d,]*(?:\.\d+)?|\.\d+)\s*[^\d]{0,12}$/;
const NEGATIVE_SIGNS: ReadonlySet<string | undefined> = new Set(["-", "−"]);
const MISSING = new Set(["", "—", "–", "-", "n/a", "na", "none"]);
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const RANK = { number: 0, text: 1, missing: 2 } as const;

type SortKey =
  | { readonly kind: "number"; readonly value: number }
  | { readonly kind: "text"; readonly value: string }
  | { readonly kind: "missing" };

const MISSING_KEY: SortKey = { kind: "missing" };

function sortKeyOf(cell: unknown): SortKey {
  if (typeof cell === "number")
    return Number.isFinite(cell) ? { kind: "number", value: cell } : MISSING_KEY;
  if (cell === null || cell === undefined) return MISSING_KEY;
  const text = String(cell).trim();
  if (MISSING.has(text.toLowerCase())) return MISSING_KEY;
  const match = NUMBER.exec(text);
  const digits = match?.[3];
  if (match !== null && digits !== undefined) {
    const sign = match[1] || match[2];
    const value = Number(digits.replaceAll(",", ""));
    if (Number.isFinite(value))
      return { kind: "number", value: NEGATIVE_SIGNS.has(sign) ? -value : value };
  }
  return { kind: "text", value: text };
}

export function sortedRowOrder(cells: readonly unknown[], direction: SortDirection): number[] {
  const sign = direction === "ascending" ? 1 : -1;
  return cells
    .map((cell, index) => ({ key: sortKeyOf(cell), index }))
    .sort((a, b) => {
      if (a.key.kind === "number" && b.key.kind === "number")
        return sign * (a.key.value - b.key.value) || a.index - b.index;
      if (a.key.kind === "text" && b.key.kind === "text")
        return sign * collator.compare(a.key.value, b.key.value) || a.index - b.index;
      return RANK[a.key.kind] - RANK[b.key.kind] || a.index - b.index;
    })
    .map((entry) => entry.index);
}

const MAX_CACHED_READS = 500;
const readCache = new Map<string, Promise<unknown>>();

export function toolResultProvider(
  sessionId: string
): Record<string, (args: Record<string, unknown>) => Promise<unknown>> {
  return {
    tool_result: async (args) => {
      const call = args["call"];
      const path = args["path"] ?? "";
      if (typeof call !== "string" || call.length === 0 || typeof path !== "string")
        throw new Error('tool_result needs {call: "<tool call id>", path: "<field.path>"}');
      const key = JSON.stringify([sessionId, call, path]);
      const cached = readCache.get(key);
      if (cached !== undefined) return cached;
      const pending = getToolResultValueApi({ sessionId, toolCallId: call, path }).then((read) => {
        if (read.status === "value") return read.value;
        throw new Error(`${call}: ${toolResultMissText(read.reason)}`);
      });
      readCache.set(key, pending);
      const oldest = readCache.keys().next();
      if (readCache.size > MAX_CACHED_READS && oldest.done !== true) readCache.delete(oldest.value);
      pending.catch(() => {
        if (readCache.get(key) === pending) readCache.delete(key);
      });
      return pending;
    }
  };
}
