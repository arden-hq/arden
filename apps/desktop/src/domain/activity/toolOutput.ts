import { TOOL_CALL_OUTPUT_STREAM } from "@/lib/protocolValues/chat";
export const LIVE_TOOL_OUTPUT_MAX_CHARS = 65_536;
export const LIVE_TOOL_OUTPUT_HEAD_CHARS = 16_384;
const TRUNCATION_MARKER = "\n\n… earlier live output truncated …\n\n";

type Stream = (typeof TOOL_CALL_OUTPUT_STREAM)[keyof typeof TOOL_CALL_OUTPUT_STREAM];

export function appendLiveToolOutput(
  current: string | undefined,
  delta: string,
  stream: Stream
): { output: string; truncated: boolean } {
  const labelled = stream === TOOL_CALL_OUTPUT_STREAM.stderr ? `\n[stderr]\n${delta}` : delta;
  const combined = (current ?? "") + labelled;
  if (combined.length <= LIVE_TOOL_OUTPUT_MAX_CHARS) {
    return { output: combined, truncated: false };
  }
  const tailChars =
    LIVE_TOOL_OUTPUT_MAX_CHARS - LIVE_TOOL_OUTPUT_HEAD_CHARS - TRUNCATION_MARKER.length;
  return {
    output:
      combined.slice(0, LIVE_TOOL_OUTPUT_HEAD_CHARS) +
      TRUNCATION_MARKER +
      combined.slice(-tailChars),
    truncated: true
  };
}
