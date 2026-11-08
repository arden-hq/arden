import { useSessionLiveStatus } from "@/hooks/useSessionLiveStatus";
import type { ActiveRow } from "@/domain/work/activeChats";
import { navigateToSession } from "@/actions/navigation";
import { prefetchSession } from "@/actions/prefetch";
import { usePreview } from "@/components/domain/preview/usePreview";
import { WorkspaceRailStatus } from "@/components/workspace/WorkspaceRail";
import { chatName } from "@/domain/chat/sessionPresentation";
import { useSharedTimeTicker } from "@/hooks/useTimeTicker";
import { formatRelativePast } from "@/lib/format/format";
import { RailRow } from "@/components/workspace/RailRow";
import { RailList } from "@/components/layout/RailList";
import { Section } from "@/components/layout/Layout";
import { railDot } from "@/components/workspace/RailDot";
const SECTION_STATUS = { ask: "ask", working: "working", unread: "unread" } as const;
export function ActiveSection({
  title,
  rows,
  kind
}: {
  readonly title: string;
  readonly rows: readonly ActiveRow[];
  readonly kind: "ask" | "working" | "unread";
}) {
  useSharedTimeTicker();
  if (rows.length === 0) return null;
  return (
    <Section label={title} variant="rail">
      <RailList>
        {rows.map((row) => (
          <ActiveSectionRow key={row.chat.session_id} row={row} kind={kind} />
        ))}
      </RailList>
    </Section>
  );
}

function ActiveSectionRow({
  row,
  kind
}: {
  readonly row: ActiveRow;
  readonly kind: "ask" | "working" | "unread";
}) {
  const preview = usePreview(
    { kind: "session", ref: row.chat.public_ref ?? row.chat.session_id },
    {
      label: chatName(row.chat),
      side: "inline",
      warm: () => void prefetchSession(row.chat.session_id)
    }
  );
  return (
    <>
      <RailRow
        density="detail"
        className="sidebar-elsewhere__row"
        data-unread={kind === "unread" ? "true" : undefined}
        {...preview.triggerProps}
        onClick={() => void navigateToSession(row.chat.session_id)}
        {...railDot(SECTION_STATUS[kind])}
        label={chatName(row.chat)}
        detail={
          <ActiveRowDetail
            sessionId={row.chat.session_id}
            runId={kind === "working" ? (row.chat.active_run_id ?? null) : null}
            line={row.line}
          />
        }
        detailTone={kind === "ask" ? "need" : undefined}
        trailing={
          <WorkspaceRailStatus tone="neutral">{formatRelativePast(row.at)}</WorkspaceRailStatus>
        }
      />
      {preview.card}
    </>
  );
}

function ActiveRowDetail({
  sessionId,
  runId,
  line
}: {
  readonly sessionId: string;
  readonly runId: string | null;
  readonly line: string;
}) {
  const progress = useSessionLiveStatus({ sessionId, runId });
  return progress.line ? `${progress.line} · ${line}` : line;
}
