import {
  BRANCH_REQUEST,
  CONTEXT_RESET,
  PARENT_MESSAGE,
  REVERT_TO,
  SESSION_NAME,
  SESSION_TARGET
} from "@arden-hq/protocol/sessions";
import { compactCount, countOf, quoted } from "@arden-hq/std/count";
import { compactSessionApi } from "@/api/core";
import {
  branchSessionApi,
  clearSessionApi,
  resetSessionContextApi,
  revertSessionApi
} from "@/api/sessions";
import { getState } from "@/stores";
import { refreshSessions } from "@/actions/session-roster";
import { renameSession, switchSession } from "@/actions/sessions";
import { refreshSessionSync } from "@/session-sync/client";
import {
  askToKeepGoing,
  changeChatTask,
  isChatTaskChange,
  startChatTask
} from "@/actions/chatTask";
import { appendError, appendStatus } from "@/actions/_shared";
import { formatUsd } from "@/lib/format/usage";
import { userErrorText } from "@/lib/format/userErrorText";

type BuiltinCommandName =
  | "reset"
  | "clear"
  | "compact"
  | "revert"
  | "branch"
  | "rename"
  | "cost"
  | "goal";

export interface BuiltinCommand {
  name: BuiltinCommandName;
  description: string;
  hidden?: boolean;
}

export const BUILTIN_COMMANDS: BuiltinCommand[] = [
  { name: "reset", description: "Reset context without deleting history" },
  { name: "clear", description: "Clear this Chat’s messages" },
  { name: "compact", description: "Compact context window" },
  { name: "revert", description: "Revert one turn" },
  { name: "branch", description: "Branch into a new Chat" },
  { name: "rename", description: "Rename this Chat", hidden: true },
  { name: "cost", description: "Show usage so far" },
  {
    name: "goal",
    description: "Keep this chat working on something until it is done"
  }
];

const BUILTIN_NAMES: ReadonlySet<string> = new Set(BUILTIN_COMMANDS.map((c) => c.name));

export function parseBuiltinCommand(text: string): { name: string; args: string } | undefined {
  if (!text.startsWith("/")) return undefined;
  const [name = "", ...rest] = text.slice(1).split(" ");
  return BUILTIN_NAMES.has(name) ? { name, args: rest.join(" ").trim() } : undefined;
}

export async function runBuiltinCommand(name: string, args: string): Promise<void> {
  const s = getState();
  const visit = s.sessionView.historyVisit;
  const ownsView = () =>
    getState().currentSessionId === s.currentSessionId &&
    getState().sessionView.historyVisit === visit;
  const status = (message: string) => {
    if (ownsView()) appendStatus(message);
  };
  const failure = (message: string) => {
    if (ownsView()) appendError(message);
  };
  switch (name) {
    case "cost": {
      const u = s.usage;
      status(
        `Current context: ${compactCount(u.contextInputTokens)} tokens, Observed: ${compactCount(u.totalTokens)} tokens, ${formatUsd(u.totalCost)}`
      );
      return;
    }
    case "goal": {
      const arg = args.trim();
      if (isChatTaskChange(arg)) {
        await changeChatTask(arg);
        return;
      }
      if (!arg) {
        await askToKeepGoing();
        return;
      }
      await startChatTask(arg);
      return;
    }
    case "reset": {
      if (!s.currentSessionId) return;
      try {
        const result = await resetSessionContextApi({
          kind: SESSION_TARGET.session,
          session_id: s.currentSessionId
        });
        refreshSessionSync({ sessionId: s.currentSessionId });
        if (result.reset.kind === CONTEXT_RESET.none) {
          failure("This chat cannot be reset right now.");
          return;
        }
        if (result.reset.messages_cleared > 0) {
          status("Context reset. Earlier messages stay in history, out of the next context.");
        } else {
          status("Context is already empty.");
        }
      } catch (error) {
        failure(userErrorText(error));
      }
      return;
    }
    case "clear": {
      if (!s.currentSessionId) return;
      try {
        await clearSessionApi({ kind: SESSION_TARGET.session, session_id: s.currentSessionId });
        if (ownsView()) {
          s.clearLocalTranscript();
          s.setHistory([]);
          s.resetUsage();
        }
        refreshSessionSync({ sessionId: s.currentSessionId });
      } catch (error) {
        failure(userErrorText(error));
      }
      return;
    }
    case "compact": {
      if (!s.currentSessionId) return;
      s.setCompacting(true);
      try {
        const result = await compactSessionApi(s.currentSessionId);
        if (result.status === "compacted") {
          refreshSessionSync({ sessionId: s.currentSessionId });
          status(result.message ?? "Context compacted.");
        } else {
          status(result.message ?? "Context below compaction threshold.");
        }
      } catch (error) {
        failure(userErrorText(error));
      } finally {
        if (ownsView()) getState().setCompacting(false);
      }
      return;
    }
    case "revert": {
      if (!s.currentSessionId) return;
      const n = parseInt(args, 10);
      const turns = Number.isFinite(n) && n > 0 ? n : 1;
      try {
        await revertSessionApi({
          target: { kind: SESSION_TARGET.session, session_id: s.currentSessionId },
          to: { kind: REVERT_TO.turns, turns }
        });
        refreshSessionSync({ sessionId: s.currentSessionId });
        status(`Reverted ${countOf(turns, "turn")}.`);
      } catch (error) {
        failure(userErrorText(error));
      }
      return;
    }
    case "rename": {
      if (!s.currentSessionId) return;
      const name = args.trim();
      if (!name) {
        failure("Usage: /rename <name>");
        return;
      }
      try {
        await renameSession(s.currentSessionId, name);
        status(`Renamed to ${quoted(name)}.`);
      } catch (error) {
        failure(userErrorText(error));
      }
      return;
    }
    case "branch": {
      if (!s.currentSessionId) return;
      const name = args.trim();
      try {
        const branched = await branchSessionApi(s.currentSessionId, {
          request: { kind: BRANCH_REQUEST.keyed, request_id: crypto.randomUUID() },
          share_resources: false,
          name: name ? { kind: SESSION_NAME.named, name } : { kind: SESSION_NAME.unnamed },
          up_to: { kind: PARENT_MESSAGE.whole }
        });
        await refreshSessions();
        if (ownsView()) await switchSession(branched.session_id);
      } catch (error) {
        failure(userErrorText(error));
      }
      return;
    }
  }
}
