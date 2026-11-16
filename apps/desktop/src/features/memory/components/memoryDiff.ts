import type { WikiRestoreSide } from "@/api/wiki";
import type { PageEditEvent } from "@/features/memory/lib/notebookTypes";

function patchStat(patch: string): string {
  let added = 0;
  let removed = 0;
  for (const line of unifiedHunkLines(patch)) {
    if (line.startsWith("+")) added += 1;
    else if (line.startsWith("-")) removed += 1;
  }
  return `+${added} −${removed}`;
}

export function pageEditStat(event: PageEditEvent): string {
  return event.diff.kind === "inline"
    ? patchStat(event.diff.patch)
    : `+${event.diff.addedLines} −${event.diff.removedLines}`;
}

/** The one restore a history entry offers, from the sides the engine says it accepts now. An
 * entry is a change, so undoing it comes first when both are offered. */
export function pageEditRestore(event: PageEditEvent): WikiRestoreSide | null {
  if (event.restorable.includes("before")) return "before";
  if (event.restorable.includes("after")) return "after";
  return null;
}

type DiffKind = "add" | "del" | "ctx" | "hunk";

interface DiffSegment {
  text: string;
  changed: boolean;
}

export interface DiffLine {
  kind: DiffKind;
  marker: string;
  text: string;
  oldLine: number | null;
  newLine: number | null;
  segments?: DiffSegment[];
}

function tokenizeWords(value: string): string[] {
  return value.match(/\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]+/gu) ?? [];
}

function coalesceSegments(
  tokens: readonly string[],
  unchanged: ReadonlySet<number>
): DiffSegment[] {
  const segments: DiffSegment[] = [];
  tokens.forEach((text, index) => {
    const changed = !unchanged.has(index);
    const previous = segments.at(-1);
    if (previous?.changed === changed) previous.text += text;
    else segments.push({ text, changed });
  });
  return segments;
}

function wordDiff(
  before: string,
  after: string
): {
  before: DiffSegment[];
  after: DiffSegment[];
} {
  const left = tokenizeWords(before);
  const right = tokenizeWords(after);
  const leftUnchanged = new Set<number>();
  const rightUnchanged = new Set<number>();

  if (left.length * right.length > 40000) {
    let prefix = 0;
    while (prefix < left.length && prefix < right.length && left[prefix] === right[prefix]) {
      leftUnchanged.add(prefix);
      rightUnchanged.add(prefix);
      prefix += 1;
    }
    let leftIndex = left.length - 1;
    let rightIndex = right.length - 1;
    while (leftIndex >= prefix && rightIndex >= prefix && left[leftIndex] === right[rightIndex]) {
      leftUnchanged.add(leftIndex);
      rightUnchanged.add(rightIndex);
      leftIndex -= 1;
      rightIndex -= 1;
    }
  } else {
    let previous = new Uint16Array(right.length + 1);
    const matrix = [previous];
    for (const leftToken of left) {
      const row = new Uint16Array(right.length + 1);
      right.forEach((rightToken, j) => {
        row[j + 1] =
          leftToken === rightToken
            ? cell(previous, j) + 1
            : Math.max(cell(previous, j + 1), cell(row, j));
      });
      matrix.push(row);
      previous = row;
    }
    let i = left.length;
    let j = right.length;
    while (i > 0 && j > 0) {
      if (left[i - 1] === right[j - 1]) {
        leftUnchanged.add(i - 1);
        rightUnchanged.add(j - 1);
        i -= 1;
        j -= 1;
      } else if (cell(matrix[i - 1], j) >= cell(matrix[i], j - 1)) {
        i -= 1;
      } else {
        j -= 1;
      }
    }
  }

  return {
    before: coalesceSegments(left, leftUnchanged),
    after: coalesceSegments(right, rightUnchanged)
  };
}

function cell(row: ArrayLike<number> | undefined, column: number): number {
  return row?.[column] ?? 0;
}

function pairingTokens(value: string): Set<string> {
  return new Set(value.toLocaleLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []);
}

function lineSimilarity(leftTokens: ReadonlySet<string>, rightTokens: ReadonlySet<string>): number {
  if (leftTokens.size === 0 || rightTokens.size === 0) return 0;
  let shared = 0;
  leftTokens.forEach((token) => {
    if (rightTokens.has(token)) shared += 1;
  });
  return shared / Math.max(leftTokens.size, rightTokens.size);
}

function pairModifiedLines(
  removed: readonly DiffLine[],
  added: readonly DiffLine[]
): Array<readonly [number, number]> {
  const rows = removed.length + 1;
  const columns = added.length + 1;
  if (removed.length === 0 || added.length === 0 || rows * columns > 40000) return [];
  const removedLines = removed.map((line) => ({
    text: line.text,
    tokens: pairingTokens(line.text)
  }));
  const addedLines = added.map((line) => ({ text: line.text, tokens: pairingTokens(line.text) }));
  const tokenChecks =
    removedLines.reduce((total, line) => total + line.tokens.size, 0) * added.length;
  if (tokenChecks > 200000) return [];
  let previousScores = new Float32Array(columns);
  const choices = [new Uint8Array(columns)];

  for (const removedLine of removedLines) {
    const scores = new Float32Array(columns);
    const choice = new Uint8Array(columns);
    addedLines.forEach((addedLine, index) => {
      const right = index + 1;
      const similarity =
        removedLine.text === addedLine.text
          ? 1
          : lineSimilarity(removedLine.tokens, addedLine.tokens);
      const paired =
        similarity >= 0.34
          ? cell(previousScores, right - 1) + similarity
          : Number.NEGATIVE_INFINITY;
      const skipLeft = cell(previousScores, right);
      const skipRight = cell(scores, right - 1);
      if (paired >= skipLeft && paired >= skipRight) {
        scores[right] = paired;
        choice[right] = 1;
      } else if (skipLeft >= skipRight) {
        scores[right] = skipLeft;
        choice[right] = 2;
      } else {
        scores[right] = skipRight;
        choice[right] = 3;
      }
    });
    choices.push(choice);
    previousScores = scores;
  }

  const pairs: Array<readonly [number, number]> = [];
  let left = removed.length;
  let right = added.length;
  while (left > 0 && right > 0) {
    const choice = cell(choices[left], right);
    if (choice === 1) {
      pairs.push([left - 1, right - 1]);
      left -= 1;
      right -= 1;
    } else if (choice === 2) {
      left -= 1;
    } else {
      right -= 1;
    }
  }
  return pairs.reverse();
}

function unifiedHunkLines(patch: string): string[] {
  const result: string[] = [];
  let oldRemaining = 0;
  let newRemaining = 0;
  for (const line of patch.split("\n")) {
    const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
    if (hunk) {
      oldRemaining = Number(hunk[1] ?? 1);
      newRemaining = Number(hunk[2] ?? 1);
      result.push(line);
      continue;
    }
    if (oldRemaining === 0 && newRemaining === 0) continue;
    if (line.startsWith("-")) oldRemaining -= 1;
    else if (line.startsWith("+")) newRemaining -= 1;
    else if (line.startsWith(" ")) {
      oldRemaining -= 1;
      newRemaining -= 1;
    } else continue;
    result.push(line);
  }
  return result;
}

export function diffLines(patch: string): DiffLine[] {
  const lines: DiffLine[] = [];
  const raw = unifiedHunkLines(patch);
  let oldLine = 1;
  let newLine = 1;
  let index = 0;

  for (let line = raw[index]; line !== undefined; line = raw[index]) {
    if (line.startsWith("@@")) {
      const match = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/);
      if (match) {
        oldLine = Number(match[1]);
        newLine = Number(match[2]);
      }
      lines.push({
        kind: "hunk",
        marker: "",
        text: line,
        oldLine: null,
        newLine: null
      });
      index += 1;
      continue;
    }
    if (!line.startsWith("-")) {
      if (line.startsWith("+")) {
        lines.push({
          kind: "add",
          marker: "+",
          text: line.slice(1),
          oldLine: null,
          newLine
        });
        newLine += 1;
      } else {
        const text = line.startsWith(" ") ? line.slice(1) : line;
        lines.push({
          kind: "ctx",
          marker: " ",
          text,
          oldLine,
          newLine
        });
        oldLine += 1;
        newLine += 1;
      }
      index += 1;
      continue;
    }

    const removed: DiffLine[] = [];
    for (let next = raw[index]; next?.startsWith("-"); next = raw[index]) {
      removed.push({
        kind: "del",
        marker: "-",
        text: next.slice(1),
        oldLine,
        newLine: null
      });
      oldLine += 1;
      index += 1;
    }
    const added: DiffLine[] = [];
    for (let next = raw[index]; next?.startsWith("+"); next = raw[index]) {
      added.push({
        kind: "add",
        marker: "+",
        text: next.slice(1),
        oldLine: null,
        newLine
      });
      newLine += 1;
      index += 1;
    }

    pairModifiedLines(removed, added).forEach(([removedIndex, addedIndex]) => {
      const before = removed[removedIndex];
      const after = added[addedIndex];
      if (before === undefined || after === undefined) return;
      const paired = wordDiff(before.text, after.text);
      before.segments = paired.before;
      after.segments = paired.after;
    });
    lines.push(...removed, ...added);
  }
  return lines;
}
