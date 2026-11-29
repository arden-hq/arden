import { quoted } from "@arden-hq/std/count";
import { navigateToSession } from "@/actions/navigation";
import { copyText } from "@/lib/desktop/clipboard";
import { terminalBridge } from "@/lib/desktop/bridge";
import { showNotice } from "@/lib/toast/toast";
import { getState } from "@/stores";
import { requestTerminalInput } from "@/stores/terminal-input";

export async function typeInNewTerminal(text: string): Promise<void> {
  const sessionId = getState().currentSessionId;
  if (terminalBridge() === undefined || sessionId === null) {
    await copyText(text);
    showNotice({
      title: `Copied ${quoted(text)}`,
      detail: "Paste it in a terminal and press Return."
    });
    return;
  }
  requestTerminalInput({ sessionId, text });
  getState().closePanel("settings");
  await navigateToSession(sessionId);
}
