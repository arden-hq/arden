import { forwardRef, useImperativeHandle, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { nameText, type SessionName } from "@arden-hq/protocol/sessions";
import {
  HOME_CHAT,
  TASK_SPACE,
  WORK_ATTACHMENT_MAX_BYTES,
  workRoutes,
  type SpaceTask,
  type SpaceWorkPage
} from "@arden-hq/protocol/spaces/work";
import { formatBytes } from "@arden-hq/std/count";
import { navigateToSession } from "@/actions/navigation";
import { cancelAgent } from "@/actions/stop-run";
import { fetchBinary } from "@/api/core";
import { createSpaceTaskAttachment } from "@/api/spaces";
import { PeekAgentRow, type RowStop } from "@/components/domain/PeekAgentRow";
import { WikiLinks } from "@/components/domain/WikiLinks";
import { Download, File01 } from "@/components/icons";
import { Section } from "@/components/layout/Layout";
import { AnchoredPopover } from "@/components/ui/AnchoredPopover";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { Button } from "@/components/ui/Button";
import { CodeWell } from "@/components/ui/CodeWell";
import { FactChip } from "@/components/ui/FactList";
import { InlineError } from "@/components/ui/InlineError";
import { Input } from "@/components/ui/Input";
import { MarkdownDocument } from "@/components/ui/MarkdownDocument";
import { MotionMark } from "@/components/ui/MotionMark";
import { PanelRow, PanelRows } from "@/components/ui/PanelRows";
import { useScrollFade } from "@/components/ui/scrollFade";
import { Skeleton } from "@/components/ui/Skeleton";
import { ReadingPeek } from "@/components/workspace/ReadingPeek";
import { isListedChat } from "@/domain/chat/sessionPresentation";
import { attachmentTextFormat, type AttachmentTextFormat } from "@/domain/work/attachmentFormat";
import { useMutationState } from "@/hooks/useMutationState";
import { LOAD_PHASE } from "@/lib/data/loadView";
import { after } from "@/lib/dom/schedule";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import { useMirror } from "@/lib/react/useMirror";
import { ICON } from "@/lib/theme/icons";
import { useStore } from "@/stores";
import { BACKGROUND_AGENT_STATUS } from "@/stores/activity-types";
import {
  agentsWorkingFor,
  backgroundAgentKey,
  selectAgentActivityRows
} from "@/stores/background-agent-domain";
import { sessionPages, useSessionPage, type SessionPageKey } from "@/stores/session-pages";
import { selectMainSpaceId } from "@/stores/session-space";
import {
  clearTaskPeekFile,
  closeTaskPeek,
  moveTaskToChat,
  refreshTasks,
  useTaskStore
} from "@/stores/tasks";

export interface TaskEvidenceHandle {
  pick(): void;
}

type Attachment = SpaceWorkPage["attachments"][number];
const PREVIEW_MAX_BYTES = 128_000;

export const TaskEvidence = forwardRef<
  TaskEvidenceHandle,
  { task: SpaceTask; attachments: SpaceWorkPage["attachments"]; mutable: boolean }
>(function TaskEvidence({ task, attachments, mutable }, ref) {
  const input = useRef<HTMLInputElement>(null);
  const { busy, error, run } = useMutationState();
  useImperativeHandle(
    ref,
    () => ({
      pick: () => {
        if (mutable && !busy) input.current?.click();
      }
    }),
    [mutable, busy]
  );
  const download = (attachment: Attachment) =>
    void run(
      async () => {
        const blob = await fetchBinary(workRoutes.attachment(attachment.attachment_id));
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = attachment.name;
        anchor.click();
        after(30_000, () => URL.revokeObjectURL(url));
      },
      (cause) =>
        `Couldn’t download the file. ${reportActionFailure("download Task file", cause, {
          context: { attachmentId: attachment.attachment_id }
        })}`
    );
  const upload = (file: File) =>
    void run(
      async () => {
        if (file.size > WORK_ATTACHMENT_MAX_BYTES)
          throw new Error(`Choose a file under ${formatBytes(WORK_ATTACHMENT_MAX_BYTES)}.`);
        await createSpaceTaskAttachment(task.item_id, {
          name: file.name,
          mediaType: file.type || "application/octet-stream",
          bytes: new Uint8Array(await file.arrayBuffer())
        });
        await refreshTasks({ itemId: task.item_id });
      },
      (cause) => `Couldn’t add the file. ${reportActionFailure("add the file", cause)}`
    );
  const [reading, setReading] = useState<Attachment | null>(null);
  const [retained, setRetained] = useState<Attachment | null>(null);
  const read = (attachment: Attachment) => {
    setReading(attachment);
    setRetained(attachment);
  };
  const asked = useTaskStore((state) => (state.peekId === task.item_id ? state.peekFile : null));
  const askedFile = attachments.find((attachment) => attachment.attachment_id === asked);
  if (askedFile && attachmentTextFormat(askedFile) && reading !== askedFile) read(askedFile);
  useMirror(askedFile, (file) => {
    if (file !== undefined) clearTaskPeekFile();
  });
  return (
    <>
      {attachments.length > 0 && (
        <Section label="Files" fold>
          <PanelRows
            label="Files"
            content="files"
            rows={attachments.map((attachment) => {
              const format = attachmentTextFormat(attachment);
              return (
                <li key={attachment.attachment_id}>
                  <PanelRow
                    as="button"
                    disabled={busy && !format}
                    onClick={format ? () => read(attachment) : () => download(attachment)}
                    tooltip={`${format ? "Read" : "Download"} ${attachment.name}`}
                    aria-label={`${format ? "Read" : "Download"} ${attachment.name}`}
                    lead={<File01 size={ICON.MD} aria-hidden />}
                    label={attachment.name}
                    meta={formatBytes(attachment.size)}
                    end={
                      format
                        ? {
                            kind: "text",
                            place: "beside",
                            node: (
                              <Button
                                size="sm"
                                variant="ghost"
                                disabled={busy}
                                onClick={() => download(attachment)}
                                title={`Download ${attachment.name}`}
                                aria-label={`Download ${attachment.name}`}
                              >
                                Download
                              </Button>
                            )
                          }
                        : undefined
                    }
                  />
                </li>
              );
            })}
          />
        </Section>
      )}
      {retained && (
        <AttachmentPeek
          attachment={retained}
          open={reading?.attachment_id === retained.attachment_id}
          busy={busy}
          onClose={() => setReading(null)}
          onExited={() => setRetained(null)}
          download={() => download(retained)}
        />
      )}
      <input
        ref={input}
        type="file"
        hidden
        disabled={!mutable || busy}
        aria-label="Add file"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) upload(file);
        }}
      />
      {busy && (
        <p className="text-muted" role="status">
          Working on the file…
        </p>
      )}
      {error && <InlineError>{error}</InlineError>}
    </>
  );
});

function AttachmentPeek({
  attachment,
  open,
  busy,
  onClose,
  onExited,
  download
}: {
  attachment: Attachment;
  open: boolean;
  busy: boolean;
  onClose: () => void;
  onExited: () => void;
  download: () => void;
}) {
  const format = attachmentTextFormat(attachment);
  return (
    <ReadingPeek
      open={open}
      onClose={onClose}
      onExited={onExited}
      layer="attachment-peek"
      title={attachment.name}
      meta={formatBytes(attachment.size)}
      ariaLabel={`File: ${attachment.name}`}
      closeLabel="Close file"
      actions={
        <Button
          iconOnly
          disabled={busy}
          onClick={download}
          aria-label={`Download ${attachment.name}`}
          title="Download"
        >
          <Download size={ICON.SM} />
        </Button>
      }
    >
      {open && format && (
        <AttachmentPreview key={attachment.attachment_id} attachment={attachment} format={format} />
      )}
    </ReadingPeek>
  );
}

type PreviewState =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; content: string; truncated: boolean };

function AttachmentPreview({
  attachment,
  format
}: {
  attachment: Attachment;
  format: AttachmentTextFormat;
}) {
  const [settled, setSettled] = useState<
    ({ readonly request: string } & Exclude<PreviewState, { status: "loading" }>) | null
  >(null);
  const [attempt, setAttempt] = useState(0);
  const request = `${attachment.attachment_id}#${attempt}`;
  const state: PreviewState = settled?.request === request ? settled : { status: "loading" };
  useAsyncWork(
    (signal) =>
      fetchBinary(workRoutes.attachment(attachment.attachment_id))
        .then(async (blob) => {
          if (signal.aborted) return;
          const content = await blob.slice(0, PREVIEW_MAX_BYTES).text();
          if (!signal.aborted)
            setSettled({
              request,
              status: "ready",
              content,
              truncated: blob.size > PREVIEW_MAX_BYTES
            });
        })
        .catch(() => {
          if (!signal.aborted) setSettled({ request, status: "error" });
        }),
    [attachment.attachment_id, request]
  );

  if (state.status === LOAD_PHASE.loading) return <Skeleton height="6rem" />;
  if (state.status === LOAD_PHASE.error)
    return (
      <InlineError onRetry={() => setAttempt((value) => value + 1)}>
        Couldn’t load this file.
      </InlineError>
    );
  return (
    <>
      {state.truncated && (
        <p className="text-muted">Preview shortened. Download to read the full file.</p>
      )}
      {state.content.length === 0 ? (
        <p className="text-muted">This file is empty.</p>
      ) : (
        <div
          className="[overflow-wrap:anywhere] scroll-thin"
          role="region"
          aria-label={attachment.name}
          tabIndex={0}
        >
          {format === "markdown" ? (
            <WikiLinks>
              <MarkdownDocument content={state.content} className="typeset-compact" />
            </WikiLinks>
          ) : (
            <CodeWell padded={false} presentation="reading">
              {state.content}
            </CodeWell>
          )}
        </div>
      )}
    </>
  );
}

export function TaskAgentsChip({ sessionId }: { sessionId: string }): React.JSX.Element | null {
  const agents = useStore(
    useShallow((s) => agentsWorkingFor(selectAgentActivityRows(s), sessionId))
  );
  const [open, setOpen] = useState(false);
  const [stops, setStops] = useState<ReadonlyMap<string, RowStop["state"]>>(new Map());
  const anchor = useRef<HTMLButtonElement>(null);
  if (agents.length === 0) return null;
  const label = `${agents.length} ${agents.length === 1 ? "agent" : "agents"}`;
  return (
    <>
      <FactChip
        ref={anchor}
        detail="Working for this Task"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((value) => !value)}
      >
        <MotionMark motion="relay" size={ICON.SM} className="text-accent" />
        <BlurSwap swapKey={label}>{label}</BlurSwap>
      </FactChip>
      <AnchoredPopover
        open={open}
        onClose={() => setOpen(false)}
        anchor={anchor}
        align="end"
        dialog
        ariaLabel="Working for this Task"
        size="md"
        padding="tight"
        closeOnScroll
      >
        <PanelRows
          heading="Working for this Task"
          rows={agents.map((agent) => {
            const key = backgroundAgentKey(agent.sessionId, agent.taskId);
            const stop: RowStop = {
              state:
                stops.get(key) ??
                (agent.status === BACKGROUND_AGENT_STATUS.running ? "idle" : "sent"),
              run: () => {
                setStops((prior) => new Map(prior).set(key, "pending"));
                void cancelAgent(agent).then((ok) =>
                  setStops((prior) => new Map(prior).set(key, ok ? "sent" : "failed"))
                );
              }
            };
            return (
              <li key={key}>
                <PeekAgentRow
                  agent={agent}
                  stop={stop}
                  onOpen={() => {
                    if (!agent.childSessionId) return;
                    setOpen(false);
                    void navigateToSession(agent.childSessionId).then(closeTaskPeek);
                  }}
                />
              </li>
            );
          })}
        />
      </AnchoredPopover>
    </>
  );
}

const chatLabel = (session: { readonly name: SessionName }): string =>
  nameText(session.name) || "Untitled Chat";

export function TaskMoveChat({
  task,
  mutable,
  choosing,
  onClose
}: {
  task: SpaceTask;
  mutable: boolean;
  choosing: boolean;
  onClose: () => void;
}): React.JSX.Element | null {
  const { busy: pending, error, run } = useMutationState();
  const mainId = useStore(selectMainSpaceId);
  const spaceId = task.space.kind === TASK_SPACE.space ? task.space.space_id : mainId;
  const move = (sessionId: string) => {
    if (!mutable || pending) return;
    void run(
      async () => {
        await moveTaskToChat({ itemId: task.item_id, sessionId });
        onClose();
      },
      (cause) =>
        `Couldn’t move the Task. ${reportActionFailure("move Task to chat", cause, {
          context: { itemId: task.item_id, sessionId }
        })}`
    );
  };
  if (!choosing) return null;
  return (
    <Section label="Move to chat" fold>
      {spaceId === null ? (
        <Skeleton height="2rem" />
      ) : (
        <ChatPicker
          task={task}
          pageKey={`space:${spaceId}`}
          disabled={!mutable || pending}
          onChoose={move}
          onClose={onClose}
        />
      )}
      {error && <InlineError>{error}</InlineError>}
    </Section>
  );
}

function ChatPicker({
  task,
  pageKey,
  disabled,
  onChoose,
  onClose
}: {
  task: SpaceTask;
  pageKey: SessionPageKey;
  disabled: boolean;
  onChoose: (sessionId: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const options = useRef<HTMLUListElement>(null);
  useScrollFade(options, true);
  const sessions = useStore((state) => state.sessions);
  const page = useSessionPage(pageKey, 11);
  const homeId = task.home_chat.kind === HOME_CHAT.chat ? task.home_chat.session_id : null;
  const available = sessions
    .filter(isListedChat)
    .filter(
      (session) =>
        session.session_id !== homeId &&
        chatLabel(session).toLocaleLowerCase().includes(query.toLocaleLowerCase())
    );
  return (
    <div className="[&>*+*]:mt-2">
      <p className="text-muted">
        Choose a Chat. This Task’s questions, approvals and results go there.
      </p>
      <Input
        aria-label="Find a Chat to move the Task to"
        placeholder="Find a Chat…"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        autoFocus
      />
      <ul
        ref={options}
        className="list-none my-0 p-0 max-h-50 overflow-y-auto scroll-thin [&_button]:w-full [&_button]:min-h-10 [&_button]:justify-start [&_button]:text-start"
      >
        {available.map((session) => (
          <li key={session.session_id}>
            <Button
              variant="ghost"
              size="sm"
              disabled={disabled}
              onClick={() => onChoose(session.session_id)}
            >
              {chatLabel(session)}
            </Button>
          </li>
        ))}
      </ul>
      {page.status.kind === LOAD_PHASE.loading && <Skeleton height="2rem" />}
      {page.status.kind === LOAD_PHASE.error && (
        <InlineError onRetry={() => void sessionPages.load(pageKey)}>
          Couldn’t load Chats.
        </InlineError>
      )}
      {page.status.kind === LOAD_PHASE.ready && available.length === 0 && (
        <p className="text-muted">
          {query
            ? "No matching Chats in this list."
            : "Create a Chat in this Space, then move it there."}
        </p>
      )}
      <div className="flex items-center justify-end gap-2">
        {page.cursor && (
          <Button
            size="sm"
            variant="ghost"
            disabled={page.status.kind === LOAD_PHASE.loading}
            onClick={() => void sessionPages.load(pageKey)}
          >
            Load more Chats
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={onClose}>
          Close
        </Button>
      </div>
    </div>
  );
}
