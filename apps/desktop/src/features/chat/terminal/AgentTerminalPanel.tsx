import { Button } from "@/components/ui/Button";
import { Stack } from "@/components/layout/Layout";
import { TabPanel } from "@/components/ui/TabPanels";
import { TAB_PANEL_KIND } from "@/components/ui/TabPanelsValues";
import { useCopy } from "@/hooks/useCopy";
import { useState } from "react";
import { useScrollEngine } from "@/hooks/useScrollEngine";
import { EmptyLine } from "@/components/ui/EmptyLine";
import { type AgentTerminalEntry, AGENT_TERMINAL_STATUS } from "@/features/chat/lib/agentTerminal";
import { formatDurationFine } from "@arden-hq/std/time";
import { fileName } from "@/lib/navigation/fileLocation";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { EDGE_SCROLL_LOOK } from "@/components/ui/EdgeScrollValues";

const FOLDED_LINES = 8;

export function AgentTerminalPanel({
  entries,
  visible
}: {
  entries: ReadonlyArray<AgentTerminalEntry>;
  visible: boolean;
}): React.JSX.Element {
  const { engine, attachScroller } = useScrollEngine();
  const { attachContent } = engine;
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());

  const toggle = (key: string) => {
    engine.hold();
    setExpanded((previous) => {
      const next = new Set(previous);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  };

  return (
    <TabPanel
      kind={TAB_PANEL_KIND.agentTerminal}
      active={visible}
      id="agent-terminal-panel"
      label="History"
    >
      {visible && entries.length === 0 && <EmptyLine>No commands in this chat yet.</EmptyLine>}
      {visible && entries.length > 0 && (
        <>
          <EdgeScroll
            ref={attachScroller}
            look={EDGE_SCROLL_LOOK.terminalHistory}
            tabIndex={0}
            aria-label="Command history"
          >
            <div ref={attachContent} className="chat-agent-terminal__entries">
              {entries.map((entry) => {
                const lines = entry.output?.replace(/\n$/, "").split("\n") ?? [];
                const folded = lines.length > FOLDED_LINES && !expanded.has(entry.key);
                const meta = entryMeta(entry);
                return (
                  <section
                    data-reveal-scope
                    key={entry.key}
                    data-scroll-key={entry.key}
                    aria-label="Command"
                    data-status={entry.status}
                  >
                    <div className="chat-agent-terminal__prompt">
                      {entry.cwd && (
                        <span className="chat-agent-terminal__cwd" title={entry.cwd}>
                          {fileName(entry.cwd)}
                        </span>
                      )}
                      <span className="chat-agent-terminal__source">
                        {entry.command ??
                          (entry.status === AGENT_TERMINAL_STATUS.running
                            ? "Receiving command…"
                            : "Command unavailable.")}
                      </span>
                      <Stack row nowrap push>
                        <span className="chat-agent-terminal__meta" data-tone={meta.tone}>
                          <span className="chat-agent-terminal__actions" data-reveal>
                            <CopyLink
                              text={[entry.command, entry.output].filter(Boolean).join("\n\n")}
                            />
                          </span>
                          {meta.text}
                        </span>
                      </Stack>
                    </div>
                    {lines.length > 0 && (
                      <pre className="chat-agent-terminal__output" data-folded={folded}>
                        {lines.join("\n")}
                      </pre>
                    )}
                    {lines.length > FOLDED_LINES && (
                      <Button
                        variant="bare"
                        className="chat-agent-terminal__more"
                        aria-expanded={!folded}
                        onClick={() => toggle(entry.key)}
                      >
                        {folded ? `Show ${lines.length - FOLDED_LINES} more lines` : "Show less"}
                      </Button>
                    )}
                  </section>
                );
              })}
            </div>
          </EdgeScroll>
        </>
      )}
    </TabPanel>
  );
}

function entryMeta(entry: AgentTerminalEntry): { text: string; tone: "quiet" | "failed" | "live" } {
  const took = entry.durationMs === undefined ? undefined : formatDurationFine(entry.durationMs);
  const join = (...parts: Array<string | undefined>) => parts.filter(Boolean).join(", ");
  if (entry.leftRunning) return { text: "left running in its own tab", tone: "live" };
  switch (entry.status) {
    case AGENT_TERMINAL_STATUS.running:
      return { text: "running", tone: "live" };
    case AGENT_TERMINAL_STATUS.needsApproval:
      return { text: "waiting for approval", tone: "quiet" };
    case AGENT_TERMINAL_STATUS.succeeded:
      return { text: join(`exit ${entry.exitCode ?? 0}`, took), tone: "quiet" };
    case AGENT_TERMINAL_STATUS.failed:
      return {
        text: join(entry.exitCode === undefined ? "failed" : `exit ${entry.exitCode}`, took),
        tone: "failed"
      };
    case AGENT_TERMINAL_STATUS.cancelled:
      return { text: join("stopped", took), tone: "quiet" };
    case AGENT_TERMINAL_STATUS.unknown:
      return { text: "outcome unknown", tone: "quiet" };
  }
}

function CopyLink({ text }: { text: string }) {
  const [copied, copy] = useCopy();
  return (
    <Button variant="bare" onClick={() => void copy(text)}>
      {copied ? "Copied" : "Copy"}
    </Button>
  );
}
