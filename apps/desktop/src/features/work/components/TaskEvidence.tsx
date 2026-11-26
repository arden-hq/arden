import { after } from "@/lib/dom/schedule";
import { useMutationState } from "@/hooks/useMutationState";
import { CodeWell } from "@/components/ui/CodeWell";
import { Section } from "@/components/layout/Layout";
import { PanelRow, PanelRows } from "@/components/ui/PanelRows";
import { forwardRef, useImperativeHandle, useRef, useState } from "react";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import { useMirror } from "@/lib/react/useMirror";
import { Skeleton } from "@/components/ui/Skeleton";
import {
  WORK_ATTACHMENT_MAX_BYTES,
  workRoutes,
  type SpaceTask,
  type SpaceWorkPage
} from "@arden-hq/protocol/spaces/work";
import { fetchBinary } from "@/api/core";
import { attachmentTextFormat, type AttachmentTextFormat } from "@/domain/work/attachmentFormat";
import { createSpaceTaskAttachment } from "@/api/spaces";
import { clearTaskPeekFile, refreshTasks, useTaskStore } from "@/stores/tasks";
import { Download, File01 } from "@/components/icons";
import { ReadingPeek } from "@/components/workspace/ReadingPeek";
import { Button } from "@/components/ui/Button";
import { MarkdownDocument } from "@/components/ui/MarkdownDocument";
import { WikiLinks } from "@/components/domain/WikiLinks";
import { ICON } from "@/lib/theme/icons";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { InlineError } from "@/components/ui/InlineError";
import { formatBytes } from "@arden-hq/std/count";

export interface TaskEvidenceHandle {
  pick(): void;
}

async function uploadAttachment(itemId: SpaceTask["item_id"], file: File): Promise<void> {
  if (file.size > WORK_ATTACHMENT_MAX_BYTES)
    throw new Error(`Choose a file under ${formatBytes(WORK_ATTACHMENT_MAX_BYTES)}.`);
  await createSpaceTaskAttachment(itemId, {
    name: file.name,
    mediaType: file.type || "application/octet-stream",
    bytes: new Uint8Array(await file.arrayBuffer())
  });
  await refreshTasks({ itemId });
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
  useImperativeHandle(
    ref,
    () => ({
      pick: () => {
        if (mutable && !busy) input.current?.click();
      }
    }),
    [mutable, busy]
  );
  const download = async (attachment: SpaceWorkPage["attachments"][number]) => {
    await run(
      async () => {
        const blob = await fetchBinary(workRoutes.attachment(attachment.attachment_id));
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = attachment.name;
        anchor.click();
        after(30_000, () => URL.revokeObjectURL(url));
      },
      (error) =>
        `Couldn’t download the file. ${reportActionFailure("download Task file", error, {
          context: { attachmentId: attachment.attachment_id }
        })}`
    );
  };
  const upload = async (file: File) => {
    await run(
      async () => {
        await uploadAttachment(task.item_id, file);
      },
      (cause) => `Couldn’t add the file. ${reportActionFailure("add the file", cause)}`
    );
  };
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
            rows={attachments.map((attachment) => (
              <AttachmentRow
                key={attachment.attachment_id}
                attachment={attachment}
                busy={busy}
                read={() => read(attachment)}
                download={() => void download(attachment)}
              />
            ))}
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
          download={() => void download(retained)}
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
          if (file) void upload(file);
        }}
      />
      {busy && (
        <p className="task-peek__muted" role="status">
          Working on the file…
        </p>
      )}
      {error && <InlineError>{error}</InlineError>}
    </>
  );
});

type Attachment = SpaceWorkPage["attachments"][number];
const PREVIEW_MAX_BYTES = 128_000;

function AttachmentRow({
  attachment,
  busy,
  read,
  download
}: {
  attachment: Attachment;
  busy: boolean;
  read: () => void;
  download: () => void;
}) {
  const format = attachmentTextFormat(attachment);
  return (
    <li>
      {/* The row takes the fill; its name opens the file and Download stands
          at its end, two buttons in one row. */}
      <PanelRow
        as="button"
        disabled={busy && !format}
        onClick={format ? read : download}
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
                    onClick={download}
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
}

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

type SettledPreview = { readonly request: string } & Exclude<PreviewState, { status: "loading" }>;

const LOADING_PREVIEW: PreviewState = { status: "loading" };

function AttachmentPreview({
  attachment,
  format
}: {
  attachment: Attachment;
  format: AttachmentTextFormat;
}) {
  const [settled, setSettled] = useState<SettledPreview | null>(null);
  const [attempt, setAttempt] = useState(0);
  const request = `${attachment.attachment_id}#${attempt}`;
  const state: PreviewState = settled?.request === request ? settled : LOADING_PREVIEW;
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

  if (state.status === "loading") return <Skeleton height="6rem" />;
  if (state.status === "error")
    return (
      <InlineError onRetry={() => setAttempt((value) => value + 1)}>
        Couldn’t load this file.
      </InlineError>
    );
  return (
    <>
      {state.truncated && (
        <p className="task-peek__muted">Preview shortened. Download to read the full file.</p>
      )}
      {state.content.length === 0 ? (
        <p className="task-peek__muted">This file is empty.</p>
      ) : (
        <div
          className="task-peek__file-content scroll-thin"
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
