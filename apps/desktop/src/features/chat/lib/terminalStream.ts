import type {
  UserTerminalBridge,
  UserTerminalEvent,
  UserTerminalSnapshot
} from "@/lib/desktop/userTerminal";

export function connectTerminalStream({
  bridge,
  sessionId,
  id,
  write,
  onExit,
  onError
}: {
  bridge: UserTerminalBridge;
  sessionId: string;
  id: string;
  write: (data: string) => void;
  onExit: (exitCode: number) => void;
  onError: (error: Error) => void;
}): () => void {
  let disposed = false;
  let cursor: number | undefined;
  const pending: UserTerminalEvent[] = [];
  const accept = (event: UserTerminalEvent) => {
    if (disposed || event.id !== id) return;
    if (cursor === undefined) {
      pending.push(event);
      return;
    }
    if (event.type === "exit") {
      onExit(event.exitCode);
      return;
    }
    if (event.cursor <= cursor) return;
    if (event.start > cursor) write("\r\n[Some terminal output is no longer available.]\r\n");
    write(event.data.slice(Math.max(0, cursor - event.start)));
    cursor = event.cursor;
  };
  const unsubscribe = bridge.onEvent(accept);
  void bridge
    .list(sessionId)
    .then((snapshots: UserTerminalSnapshot[]) => {
      if (disposed) return;
      const snapshot = snapshots.find((item) => item.id === id);
      if (!snapshot) throw new Error("This terminal has closed. Open a new terminal to continue.");
      if (snapshot.cursor > snapshot.output.length)
        write("[Earlier terminal output is no longer available.]\r\n");
      write(snapshot.output);
      cursor = snapshot.cursor;
      if (snapshot.state.kind === "exited") onExit(snapshot.state.exitCode);
      for (const event of pending) accept(event);
      pending.length = 0;
    })
    .catch((cause: unknown) => {
      if (!disposed) onError(cause instanceof Error ? cause : new Error(String(cause)));
    });
  return () => {
    disposed = true;
    pending.length = 0;
    unsubscribe();
  };
}
