import { useStore } from "@/stores";
import { CloseButton } from "@/components/ui/CloseButton";
import { ComposerAttachments, ComposerFoot } from "@/components/layout/ComposerLayout";
import { ComposerField } from "@/components/ui/ComposerField";
import { InlineError } from "@/components/ui/InlineError";
import { readAttachments } from "@/features/chat/lib/composerAttachments";
import { withAddedFiles } from "@/stores/composer-draft";
import type { AgentPeekComposerState, SideDraft } from "@/features/chat/lib/useAgentPeekComposer";

export function AgentPeekComposer({
  side,
  childChat,
  composer
}: {
  side: SideDraft | undefined;
  childChat: boolean;
  composer: AgentPeekComposerState;
}): React.JSX.Element {
  const {
    images,
    setImages,
    files,
    setFiles,
    retry,
    preparing,
    sending,
    sendError,
    setSendError,
    composerText,
    setDraft,
    send
  } = composer;
  return (
    <ComposerFoot>
      {sendError && <InlineError>{sendError}</InlineError>}
      {(images.length > 0 || files.length > 0) && (
        <ComposerAttachments>
          {images.map((_image, index) => (
            <CloseButton
              variant="bare"
              key={index}
              className="inline-flex items-center gap-1 py-0.5 px-2 border border-edge rounded-full text-metadata text-muted hover:text-danger"
              title="Remove image"
              disabled={retry !== null}
              onClick={() => setImages((current) => current.filter((_, i) => i !== index))}
            >
              Image {index + 1}{" "}
            </CloseButton>
          ))}
          {files.map((file) => (
            <CloseButton
              variant="bare"
              key={file.path}
              className="inline-flex items-center gap-1 py-0.5 px-2 border border-edge rounded-full text-metadata text-muted hover:text-danger"
              title={file.path}
              aria-label={`Remove attached file ${file.name}`}
              disabled={retry !== null}
              onClick={() =>
                setFiles((current) => current.filter((held) => held.path !== file.path))
              }
            >
              <span className="max-w-[24ch] truncate">{file.name}</span>
            </CloseButton>
          ))}
        </ComposerAttachments>
      )}
      <ComposerField
        layout="inline"
        value={side?.phase === "sending" ? "" : composerText}
        onChange={(value) => {
          if (side?.phase === "editing")
            useStore.getState().setChildChatDraft({ ...side, text: value });
          else if (!preparing && retry === null) setDraft(value);
        }}
        onSubmit={send}
        placeholder={childChat ? "Message side chat…" : "Steer agent…"}
        ariaLabel={childChat ? "Message side chat" : "Steer agent"}
        busy={sending || side?.phase === "sending"}
        autoFocus
        submitLabel={side?.phase === "retry" ? "Retry side chat" : "Send"}
        attach={{
          disabled: preparing || retry !== null,
          label: "Attach files",
          onFiles: (picked: File[]) => {
            void readAttachments(picked).then((read) => {
              setImages((current) => [...current, ...read.images]);
              setFiles((current) => withAddedFiles(current, read.files));
              setSendError(read.failure ?? null);
            });
          }
        }}
      />
    </ComposerFoot>
  );
}
