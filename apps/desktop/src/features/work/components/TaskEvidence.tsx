import { forwardRef, useImperativeHandle, useRef, useState } from "react";
import {
  WORK_ATTACHMENT_MAX_BYTES,
  workRoutes,
  type SpaceTask,
  type SpaceWorkPage
} from "@arden-hq/protocol/spaces/work";
import { formatBytes } from "@arden-hq/std/count";
import { fetchBinary } from "@/api/core";
import { createSpaceTaskAttachment } from "@/api/spaces";
import { WikiLinks } from "@/components/domain/WikiLinks";
import { ChevronRight, Download, File01 } from "@/components/icons";
import { Card, Section } from "@/components/layout/Layout";
import { Button } from "@/components/ui/Button";
import { CodeWell } from "@/components/ui/CodeWell";
import { InlineError } from "@/components/ui/InlineError";
import { ListRow } from "@/components/ui/ListRow";
import { MarkdownDocument } from "@/components/ui/MarkdownDocument";
import { MoreRow } from "@/components/ui/PanelRows";
import { Skeleton } from "@/components/ui/Skeleton";
import { useFold } from "@/components/ui/useFold";
import { ReadingPeek } from "@/components/workspace/ReadingPeek";
import { attachmentTextFormat, type AttachmentTextFormat } from "@/domain/work/attachmentFormat";
import { useMutationState } from "@/hooks/useMutationState";
import { LOAD_PHASE } from "@/lib/data/loadView";
import { after } from "@/lib/dom/schedule";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import { useMirror } from "@/lib/react/useMirror";
import { ICON } from "@/lib/theme/icons";
import { clearTaskPeekFile, refreshTasks, useTaskStore } from "@/stores/tasks";

export interface TaskEvidenceHandle {
  pick(): void;
  open(attachment: Attachment): void;
  download(attachment: Attachment): void;
}

type Attachment = SpaceWorkPage["attachments"][number];
const PREVIEW_MAX_BYTES = 128_000;

export function TaskFilesSection({
  attachments,
  onOpen,
  onDownload
}: {
  readonly attachments: SpaceWorkPage["attachments"];
  readonly onOpen: (attachment: Attachment) => void;
  readonly onDownload: (attachment: Attachment) => void;
}): React.JSX.Element | null {
  const files = useFold(attachments);
  if (attachments.length === 0) return null;
  return (
    <Section label="Files" meta={String(attachments.length)}>
      <Card kind="rows">
        {files.shown.map((attachment) => {
          const format = attachmentTextFormat(attachment);
          return (
            <ListRow
              key={attachment.attachment_id}
              as="button"
              density="compact"
              onClick={format ? () => onOpen(attachment) : () => onDownload(attachment)}
              tooltip={`${format ? "Read" : "Download"} ${attachment.name}`}
              aria-label={`${format ? "Read" : "Download"} ${attachment.name}`}
              lead={<File01 size={ICON.SM} aria-hidden className="text-muted" />}
              label={attachment.name}
              meta={formatBytes(attachment.size)}
              end={
                format
                  ? { kind: "chevron", node: <ChevronRight size={ICON.SM} aria-hidden /> }
                  : { kind: "icon", node: <Download size={ICON.SM} aria-hidden /> }
              }
            />
          );
        })}
        {files.hidden > 0 && <MoreRow hidden={files.hidden} onShow={files.unfold} />}
      </Card>
    </Section>
  );
}

export const TaskEvidence = forwardRef<
  TaskEvidenceHandle,
  {
    task: SpaceTask;
    attachments: SpaceWorkPage["attachments"];
    mutable: boolean;
  }
>(function TaskEvidence({ task, attachments, mutable }, ref) {
  const input = useRef<HTMLInputElement>(null);
  const { busy, error, run } = useMutationState();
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
  useImperativeHandle(ref, () => ({
    pick: () => {
      if (mutable && !busy) input.current?.click();
    },
    open: (attachment) => read(attachment),
    download: (attachment) => {
      if (!busy) download(attachment);
    }
  }));
  const asked = useTaskStore((state) => (state.peekId === task.item_id ? state.peekFile : null));
  const askedFile = attachments.find((attachment) => attachment.attachment_id === asked);
  if (askedFile && attachmentTextFormat(askedFile) && reading !== askedFile) read(askedFile);
  useMirror(askedFile, (file) => {
    if (file !== undefined) clearTaskPeekFile();
  });
  return (
    <>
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
