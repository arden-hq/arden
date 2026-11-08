export interface MarkdownFence {
  readonly marker: "`" | "~";
  readonly length: number;
}

export function advanceMarkdownFence(
  line: string,
  open: MarkdownFence | undefined
): MarkdownFence | undefined {
  const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
  if (!match) return open;
  const [, fence = "", info = ""] = match;
  const marker = fence.startsWith("`") ? "`" : "~";
  if (open) {
    return marker === open.marker && fence.length >= open.length && /^[ \t]*$/.test(info)
      ? undefined
      : open;
  }
  if (marker === "`" && info.includes("`")) return undefined;
  return { marker, length: fence.length };
}

export function codeDocument(content: string, language: string): string {
  const longestFence = Math.max(
    0,
    ...Array.from(content.matchAll(/`+/g), (match) => match[0].length)
  );
  const fence = "`".repeat(Math.max(3, longestFence + 1));
  return `${fence}${language}\n${content}${content.endsWith("\n") ? "" : "\n"}${fence}`;
}

export function fencesClosed(source: string): boolean {
  let open: MarkdownFence | undefined;
  for (const line of source.split("\n")) open = advanceMarkdownFence(line, open);
  return open === undefined;
}
