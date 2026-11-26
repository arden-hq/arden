import { toolResultMissText } from "@arden-hq/answer-ui/tool-result";
import { getToolResultValueApi } from "@/api/chat";
import { TOOL_RESULT_VALUE_STATUS } from "@/lib/protocolValues/chat";

const MAX_CACHED_READS = 500;
const readCache = new Map<string, Promise<unknown>>();

const rememberRead = (key: string, read: Promise<unknown>): void => {
  readCache.set(key, read);
  const oldest = readCache.keys().next();
  if (readCache.size > MAX_CACHED_READS && oldest.done !== true) readCache.delete(oldest.value);
};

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
        if (read.status === TOOL_RESULT_VALUE_STATUS.value) return read.value;
        throw new Error(`${call}: ${toolResultMissText(read.reason)}`);
      });
      rememberRead(key, pending);
      pending.catch(() => {
        if (readCache.get(key) === pending) readCache.delete(key);
      });
      return pending;
    }
  };
}
