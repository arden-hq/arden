import {
  BRANCH_REQUEST,
  PARENT_MESSAGE,
  REVERT_TO,
  SESSION_NAME,
  SESSION_TARGET
} from "@arden-hq/protocol/sessions";
import { compactCount, countOf, quoted } from "@arden-hq/std/count";
import { compactSessionApi } from "@/api/core";
import { branchSessionApi, clearSessionApi, revertSessionApi } from "@/api/sessions";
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
import { openChildChatDraft } from "@/actions/child-chat";
import { CONTEXT_COMPACTION_RESPONSE_STATUS } from "@/lib/protocolValues/context";

const BUILTIN_COMMAND_NAME = {
  clear: "clear",
  compact: "compact",
  revert: "revert",
  branch: "branch",
  side: "side",
  rename: "rename",
  cost: "cost",
  goal: "goal"
} as const;
type BuiltinCommandName = (typeof BUILTIN_COMMAND_NAME)[keyof typeof BUILTIN_COMMAND_NAME];

export interface BuiltinCommand {
  name: BuiltinCommandName;
  description: string;
  hidden?: boolean;
}

export const BUILTIN_COMMANDS: BuiltinCommand[] = [
  { name: BUILTIN_COMMAND_NAME.clear, description: "Clear this Chat’s messages" },
  { name: BUILTIN_COMMAND_NAME.compact, description: "Compact context window" },
  { name: BUILTIN_COMMAND_NAME.revert, description: "Revert one turn" },
  { name: BUILTIN_COMMAND_NAME.branch, description: "Branch into a new Chat" },
  { name: BUILTIN_COMMAND_NAME.side, description: "Open a side chat from this Chat" },
  { name: BUILTIN_COMMAND_NAME.rename, description: "Rename this Chat", hidden: true },
  { name: BUILTIN_COMMAND_NAME.cost, description: "Show usage so far" },
  {
    name: BUILTIN_COMMAND_NAME.goal,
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
    case BUILTIN_COMMAND_NAME.side: {
      openChildChatDraft();
      return;
    }
    case BUILTIN_COMMAND_NAME.cost: {
      const u = s.usage;
      status(
        `Current context: ${compactCount(u.contextInputTokens)} tokens, Observed: ${compactCount(u.totalTokens)} tokens, ${formatUsd(u.totalCost)}`
      );
      return;
    }
    case BUILTIN_COMMAND_NAME.goal: {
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
    case BUILTIN_COMMAND_NAME.clear: {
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
    case BUILTIN_COMMAND_NAME.compact: {
      if (!s.currentSessionId) return;
      s.setCompacting(true);
      try {
        const result = await compactSessionApi(s.currentSessionId);
        if (result.status === CONTEXT_COMPACTION_RESPONSE_STATUS.compacted) {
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
    case BUILTIN_COMMAND_NAME.revert: {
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
    case BUILTIN_COMMAND_NAME.rename: {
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
    case BUILTIN_COMMAND_NAME.branch: {
      if (!s.currentSessionId) return;
      const name = args.trim();
      try {
        const branched = await branchSessionApi(s.currentSessionId, {
          request: { kind: BRANCH_REQUEST.keyed, request_id: crypto.randomUUID() },
          share_resources: false,
          disposition: "retained",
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
