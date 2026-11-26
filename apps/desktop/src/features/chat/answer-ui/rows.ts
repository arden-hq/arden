import { use, useState } from "react";
import { useReducedMotionConfig } from "motion/react";
import { EASE_OUT, MOTION } from "@/lib/motion/tokens";
import { AnswerBlockSnapContext } from "@/features/chat/answer-ui/blockHost";

export const asNumber = (v: unknown): number =>
  typeof v === "number" && Number.isFinite(v) ? v : Number(v);

const BEAT = { duration: MOTION.snap, ease: EASE_OUT } as const;
const ROW_IN = { opacity: 1, height: "auto" } as const;
const ROW_OUT = { opacity: 0, height: 0 } as const;

export type UseRowMotionResult = {
  presence: string;
  row:
    | {
        layout?: never;
        initial?: never;
        animate?: never;
        exit?: never;
        transition?: never;
        style?: never;
      }
    | {
        layout: "position";
        initial: { readonly opacity: 0; readonly height: 0 };
        animate: { readonly opacity: 1; readonly height: "auto" };
        exit: { readonly opacity: 0; readonly height: 0 };
        transition: { readonly duration: 0.12; readonly ease: readonly [0.22, 1, 0.36, 1] };
        style: { overflow: string };
      };
};

export function useRowMotion(keys: readonly string[]): UseRowMotionResult {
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

const rowNames = (firsts: readonly string[]) => {
  const seen = new Map<string, number>();
  return firsts.map((base) => {
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return n === 0 ? base : `${base}#${n}`;
  });
};

const repeats = (firsts: readonly string[]) => new Set(firsts).size < firsts.length;

function reconcileRowKeys(previous: readonly RowKey[], cells: readonly unknown[]): RowKey[] {
  const firsts = cells.map((v) => String(v ?? ""));
  const names = rowNames(firsts);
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
    const key = carried[i] ?? freshKey(name, used);
    used.add(key);
    return { first: firsts[i] ?? "", name, key };
  });
}

function freshKey(name: string, used: ReadonlySet<string>): string {
  if (!used.has(name)) return name;
  let n = 1;
  while (used.has(`${name}~${n}`)) n += 1;
  return `${name}~${n}`;
}

export function useRowKeys(firsts: readonly unknown[]): readonly string[] {
  const [rows, setRows] = useState(() => reconcileRowKeys([], firsts));
  const changed =
    rows.length !== firsts.length || rows.some((row, i) => row.first !== String(firsts[i] ?? ""));
  const next = changed ? reconcileRowKeys(rows, firsts) : rows;
  if (changed) setRows(next);
  return next.map((row) => row.key);
}
