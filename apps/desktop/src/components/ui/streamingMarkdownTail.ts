import { advanceMarkdownFence, type MarkdownFence } from "@/lib/markdown/markdownFence";

interface TailScan {
  readonly open: boolean;
  readonly spanEnd: number;
  readonly doubles: number;
  readonly singles: number;
}

const OPEN_TAIL: TailScan = { open: true, spanEnd: 0, doubles: 0, singles: 0 };

const OPEN_IMAGE = /(?<!\\)!\[[^\]\n]*$|(?<!\\)!\[[^\]\n]*\]\([^)\n]*$/;
const OPEN_LINK = /(?<!\\)\[([^\]\n]+)\]\([^)\n]*$/;
const TRAILING_SPACE = /\s*$/;
const MARKDOWN_MARK = { escape: "\\", backtick: "`", star: "*", displayMath: "$$" } as const;

type MarkdownMark = (typeof MARKDOWN_MARK)[keyof typeof MARKDOWN_MARK];

export function healStreamingTail(source: string): string {
  const scan = scanTail(source);
  if (scan.open) return source;
  const healed = source.slice(0, scan.spanEnd) + dropOpenTargets(source.slice(scan.spanEnd));
  const closers = emphasisClosers(scanTail(healed));
  return closers === "" ? healed : healed.replace(TRAILING_SPACE, `${closers}$&`);
}

function dropOpenTargets(tail: string): string {
  return tail.replace(OPEN_IMAGE, "").replace(OPEN_LINK, "$1");
}

function emphasisClosers({ doubles, singles }: TailScan): string {
  return `${doubles % 2 === 1 ? "**" : ""}${singles % 2 === 1 ? "*" : ""}`;
}

function scanTail(source: string): TailScan {
  let fence: MarkdownFence | undefined;
  let displayMath = false;
  let start = 0;
  let cursor = 0;

  while (cursor <= source.length) {
    const newline = source.indexOf("\n", cursor);
    const lineEnd = newline < 0 ? source.length : newline;
    const line = source.slice(cursor, lineEnd);
    const previousFence = fence;
    fence = advanceMarkdownFence(line, fence);

    if (previousFence || fence) {
      if (fence === undefined) start = lineEnd + 1;
    } else if (!fence && line.trim() === MARKDOWN_MARK.displayMath) {
      displayMath = !displayMath;
      if (!displayMath) start = lineEnd + 1;
    }

    if (newline < 0) break;
    cursor = newline + 1;
  }

  if (fence !== undefined || displayMath) return OPEN_TAIL;
  return scanInline(source, start);
}

function scanInline(source: string, start: number): TailScan {
  let index = start;
  let spanEnd = start;
  let doubles = 0;
  let singles = 0;

  while (index < source.length) {
    const char = source[index];
    if (char === MARKDOWN_MARK.escape) {
      index += 2;
      continue;
    }
    if (char === MARKDOWN_MARK.backtick) {
      const ticks = runLength(source, index, MARKDOWN_MARK.backtick);
      const close = closingRun(source, index + ticks, ticks);
      if (close < 0) return OPEN_TAIL;
      index = close;
      spanEnd = close;
      continue;
    }
    if (char === MARKDOWN_MARK.star) {
      const run = runLength(source, index, MARKDOWN_MARK.star);
      if (!isSpace(source[index - 1]) || !isSpace(source[index + run])) {
        doubles += Math.floor(run / 2);
        singles += run % 2;
      }
      index += run;
      continue;
    }
    index += 1;
  }

  return { open: false, spanEnd, doubles, singles };
}

function runLength(source: string, from: number, char: MarkdownMark): number {
  let end = from;
  while (source[end] === char) end += 1;
  return end - from;
}

function closingRun(source: string, from: number, length: number): number {
  let index = from;
  while (index < source.length) {
    if (source[index] !== MARKDOWN_MARK.backtick) {
      index += 1;
      continue;
    }
    const run = runLength(source, index, MARKDOWN_MARK.backtick);
    if (run === length) return index + run;
    index += run;
  }
  return -1;
}

function isSpace(char: string | undefined): boolean {
  return char === undefined || /\s/.test(char);
}
