const MARKDOWN_FENCE_MARKER = { backtick: "`", tilde: "~" } as const;
type MarkdownFenceMarker = (typeof MARKDOWN_FENCE_MARKER)[keyof typeof MARKDOWN_FENCE_MARKER];

export interface MarkdownFence {
  readonly marker: MarkdownFenceMarker;
  readonly length: number;
}

export function advanceMarkdownFence(
  line: string,
  open: MarkdownFence | undefined
): MarkdownFence | undefined {
  const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
  if (!match) return open;
  const [, fence = "", info = ""] = match;
  const marker = fence.startsWith(MARKDOWN_FENCE_MARKER.backtick)
    ? MARKDOWN_FENCE_MARKER.backtick
    : MARKDOWN_FENCE_MARKER.tilde;
  if (open) {
    return marker === open.marker && fence.length >= open.length && /^[ \t]*$/.test(info)
      ? undefined
      : open;
  }
  if (marker === MARKDOWN_FENCE_MARKER.backtick && info.includes(MARKDOWN_FENCE_MARKER.backtick))
    return undefined;
  return { marker, length: fence.length };
}

export function codeDocument(content: string, language: string): string {
  const longestFence = Math.max(
    0,
    ...Array.from(content.matchAll(/`+/g), (match) => match[0].length)
  );
  const fence = MARKDOWN_FENCE_MARKER.backtick.repeat(Math.max(3, longestFence + 1));
  return `${fence}${language}\n${content}${content.endsWith("\n") ? "" : "\n"}${fence}`;
}

export function fencesClosed(source: string): boolean {
  let open: MarkdownFence | undefined;
  for (const line of source.split("\n")) open = advanceMarkdownFence(line, open);
  return open === undefined;
}
