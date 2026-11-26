import { copyText } from "@/lib/desktop/clipboard";
import { revealLocalPath } from "@/actions/localFiles";
import type { MenuEntry } from "@/lib/menu/model";
import type { UserTerminalSnapshot } from "@/lib/desktop/userTerminal";
export function terminalMenuEntries(
  terminals: readonly UserTerminalSnapshot[],
  id: string | undefined,
  close: (id: string) => Promise<void>
): MenuEntry[] {
  const terminal = terminals.find((candidate) => candidate.id === id);
  if (!terminal) return [];
  return [
    { id: "copy-cwd", label: "Copy working directory", run: () => void copyText(terminal.cwd) },
    { id: "reveal", label: "Show in Finder", run: () => void revealLocalPath(terminal.cwd) },
    { id: "sep", type: "separator" },
    {
      id: "close-others",
      label: "Close other terminals",
      disabled: terminals.length < 2,
      run: () => {
        for (const other of terminals) if (other.id !== terminal.id) void close(other.id);
      }
    },
    { id: "close", label: "Close terminal", run: () => void close(terminal.id) }
  ];
}
