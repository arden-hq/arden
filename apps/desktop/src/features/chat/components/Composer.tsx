import { afterFrames } from "@/lib/dom/schedule";
import { sessionById } from "@/stores/session-sets";
import { useViewStore } from "@/stores/view";
import { navigateToAppDestinationRef } from "@/actions/navigation";
import { parseAppDestinationHref } from "@/lib/navigation/appDestination";
import { useCallback, useRef, useState } from "react";
import { useTimeout } from "@/lib/react/useTimeout";
import clsx from "clsx";
import { useComposerLayout } from "@/features/chat/hooks/useComposerLayout";
import { useComposerDraft } from "@/features/chat/hooks/useComposerDraft";
import { useStore } from "@/stores";
import {
  COMPOSER_DRAFT_MODE,
  composerDraftKey,
  selectComposerDraft,
  selectPendingFiles,
  selectPendingImages,
  selectReplyTo
} from "@/stores/composer-draft";
import { viewSkill } from "@/actions/skills";
import { cancelQueuedMessage } from "@/actions/queued-messages";
import { stopRun } from "@/actions/stop-run";
import { parseBuiltinCommand } from "@/actions/builtins";
import { QueueCard } from "@/features/chat/components/QueueCard";
import { CommandPicker } from "@/features/chat/components/CommandPicker";
import { selectComposerPlaceholder } from "@/features/chat/lib/emptyChat";
import { useServiceOutage } from "@/lib/desktop/serviceScreen";
import { QuestionDock } from "@/features/chat/components/QuestionDock";
import { useComposerAnswer } from "@/features/chat/hooks/useComposerAnswer";
import { HeightGlide } from "@/components/ui/HeightGlide";
import { RichTextField } from "@/components/ui/RichTextField";
import { ComposerToolbar, type ComposerAction } from "@/features/chat/components/ComposerToolbar";
import { ComposerDictation } from "@/features/chat/components/ComposerDictation";
import { useDictation } from "@/features/chat/hooks/useDictation";
import { speechBridge } from "@/lib/desktop/bridge";
import { useEventListener } from "@/lib/react/useEventListener";
import { draftOfMessage } from "@/features/chat/lib/composerHelpers";
import { pasteIntoComposer } from "@/features/chat/lib/composerAttachments";
import { usePromptHistory } from "@/features/chat/hooks/usePromptHistory";
import { carriesDragPayload, readDragPayload, DRAG_PAYLOAD_KIND } from "@/lib/dom/drag";
import {
  caretOffset,
  insertChatMention,
  insertEntityReference,
  insertMention,
  renderDraft,
  serializeEditor
} from "@/features/chat/lib/mentionEditor";
import { placeCaretAtEnd } from "@/lib/dom/caret";
import { QUEUE_CAP } from "@/stores/queue-cap";
import { useDepsChanged } from "@/hooks/useDepsChanged";
import {
  ComposerInputRow,
  ComposerLayout,
  ComposerPrelude,
  ComposerStack,
  ComposerWrap
} from "@/components/layout/ComposerLayout";
import { useMounted } from "@/lib/react/useMounted";
import { useAfterLayout } from "@/lib/react/observeLayout";
import { useComposerPicker } from "@/features/chat/hooks/useComposerPicker";
import { useComposerSend } from "@/features/chat/hooks/useComposerSend";
import { handleComposerKey } from "@/features/chat/lib/composerKeys";
import { ComposerBanners } from "@/features/chat/components/ComposerBanners";
import { INPUT_EVENT_TYPE } from "@/lib/dom/inputEventType";
import { answerInComposer } from "@/stores/questions";

export function Composer(): React.JSX.Element {
  const sessionId = useStore((state) => state.currentSessionId);
  return <SessionComposer key={sessionId ?? "new-chat"} sessionId={sessionId} />;
}

function SessionComposer({ sessionId }: { sessionId: string | null }) {
  const mounted = useMounted();
  const { draft, typeDraft, writeDraft: setDraft, flushDraft } = useComposerDraft(sessionId);
  const running = useStore((s) => s.running);
  const connected = useStore((s) => s.connected);
  const editingId = useStore((s) => s.editingId);
  const queueEdit = useStore((s) => selectComposerDraft(s).mode === COMPOSER_DRAFT_MODE.queueEdit);
  const setEditingId = useStore((s) => s.setEditingId);
  const replyTo = useStore(selectReplyTo);
  const setReplyTo = useStore((s) => s.setReplyTo);
  const pickerIndex = useViewStore((s) => s.commandPickerIndex);
  const setPickerIndex = useViewStore((s) => s.setCommandPickerIndex);
  const skills = useStore((s) => s.skills);
  const sessions = useStore((s) => s.sessions);
  const pendingImages = useStore(selectPendingImages);
  const pendingFiles = useStore(selectPendingFiles);
  const removePendingFile = useStore((s) => s.removePendingFile);
  const patchComposerDraft = useStore((s) => s.patchComposerDraft);
  const removePendingImage = useStore((s) => s.removePendingImage);
  const clearPendingImages = useStore((s) => s.clearPendingImages);
  const outage = useServiceOutage();
  const idlePlaceholder = useStore(selectComposerPlaceholder);
  const placeholder = outage ? "Message Arden. It sends when it’s back." : idlePlaceholder;
  const queuedCount = useStore((s) => s.queuedMessages.length);
  const answer = useComposerAnswer(sessionId);
  const inputPlaceholder = answer.active ? "Write your answer" : placeholder;
  const formRef = useRef<HTMLFormElement>(null);
  const queueFull = queuedCount >= QUEUE_CAP;
  const inputRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const canDictate = speechBridge() !== undefined;
  const dictation = useDictation(inputRef, { enabled: canDictate });
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [caret, setCaret] = useState(0);
  const picker = useComposerPicker({
    draft,
    caret,
    setCaret,
    setDraft,
    inputRef,
    skills,
    pickerIndex,
    setPickerIndex
  });
  const { mention, query, filteredCommands, pickerOpen, pickerNav, applyPickerSelection } = picker;
  const history = usePromptHistory({ draft, caret, blocked: pickerOpen, setDraft });

  const { submit, attachFiles, attachmentPendingCount, attachmentError } = useComposerSend({
    sessionId,
    answer,
    remember: history.remember,
    flushDraft,
    mounted,
    inputRef
  });
  const hasDraft = draft.trim().length > 0;
  const hasAttachments = pendingImages.length > 0 || pendingFiles.length > 0;
  const hasContent = hasDraft || hasAttachments;
  const disabled = outage || !connected || !hasContent || attachmentPendingCount > 0;
  const runningContentAction: ComposerAction = replyTo === null ? "queue" : "steer";
  const runningAction: ComposerAction = hasContent ? runningContentAction : "stop";
  const localCommand = !editingId && !queueEdit && !hasAttachments && parseBuiltinCommand(draft);
  const composerAction: ComposerAction =
    running && !answer.active && !localCommand ? runningAction : "send";

  const [working, setWorking] = useState(false);
  const runningChanged = useDepsChanged([running]);
  if (runningChanged) setWorking(false);
  const showWorking = running && working;
  useTimeout(() => setWorking(true), running ? 350 : null);

  useAfterLayout(() => {
    const el = inputRef.current;
    if (!el) return;
    if (serializeEditor(el) === draft) return;
    renderDraft(el, draft, skills, sessions);
    if (document.activeElement === el) placeCaretAtEnd(el);
  }, [draft, skills, sessions]);

  useComposerLayout({ bodyRef, content: [draft, skills, sessions] });

  useEventListener(document, "selectionchange", () => {
    const el = inputRef.current;
    if (!el || document.activeElement !== el) return;
    setCaret(caretOffset(el));
  });

  const [dragOver, setDragOver] = useState(false);

  function cancelEdit() {
    setEditingId(null);
    setDraft("");
    clearPendingImages();
    patchComposerDraft(composerDraftKey(sessionId), {
      mode: COMPOSER_DRAFT_MODE.message,
      files: []
    });
  }

  const editQueuedMessage = useCallback(
    (message: import("@/stores").QueuedMessage) => {
      const { text, files, images } = draftOfMessage(message.text, message.images);
      cancelQueuedMessage(message.clientId);
      setEditingId(null);
      answerInComposer(null);
      patchComposerDraft(composerDraftKey(sessionId), {
        mode: COMPOSER_DRAFT_MODE.queueEdit,
        text,
        files,
        images,
        replyTo: null,
        answerText: null
      });
      afterFrames(1, () => {
        const el = inputRef.current;
        if (!el) return;
        el.focus({ preventScroll: true });
        placeCaretAtEnd(el);
      });
    },
    [patchComposerDraft, sessionId, setEditingId]
  );

  const toolbar = (
    <ComposerToolbar
      onAttach={() => fileInputRef.current?.click()}
      action={composerAction}
      sendDisabled={disabled}
      queueFull={queueFull}
      working={showWorking}
      onStop={() => void stopRun()}
      onSteer={() => submit("steer")}
      dictation={canDictate ? <ComposerDictation dictation={dictation} /> : undefined}
    />
  );

  return (
    <ComposerStack>
      <QueueCard onEdit={editQueuedMessage} />
      <ComposerWrap>
        {sessionId !== null && <QuestionDock sessionId={sessionId} composer={formRef} />}
        {pickerOpen && query !== null && (
          <CommandPicker
            referenceTargets={picker.referenceTargets}
            error={picker.entityError}
            query={query}
            trigger={mention?.trigger ?? "/"}
            onSelect={applyPickerSelection}
            skillsOnly={mention !== null && mention.start > 0}
          />
        )}
        {history.picker}
        <form
          ref={formRef}
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
          onDragOver={(e) => {
            if (
              !carriesDragPayload(e.dataTransfer) &&
              !Array.from(e.dataTransfer.types).includes("Files")
            )
              return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "copy";
            setDragOver(true);
          }}
          onDragLeave={(e) => {
            if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))
              return;
            setDragOver(false);
          }}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            const dropped = readDragPayload(e.dataTransfer);
            if (dropped.length > 0) {
              const el = inputRef.current;
              if (!el) return;
              for (const item of dropped) {
                const end = serializeEditor(el).length;
                if (item.kind === DRAG_PAYLOAD_KIND.chat) {
                  const session = sessionById(sessions, item.session_id);
                  if (session?.public_ref) insertChatMention(el, end, end, session);
                } else {
                  insertEntityReference(el, end, end, item);
                }
              }
              setDraft(serializeEditor(el));
              setCaret(caretOffset(el));
              return;
            }
            void attachFiles(Array.from(e.dataTransfer.files));
          }}
          onPointerDown={(e) => {
            const target = e.target as HTMLElement;
            if (
              !e.currentTarget.contains(target) ||
              target.closest(
                "button, a, input, select, textarea, label, [contenteditable], [role='textbox']"
              )
            )
              return;
            const el = inputRef.current;
            if (!el) return;
            e.preventDefault();
            if (document.activeElement !== el) el.focus();
            placeCaretAtEnd(el);
          }}
          className={clsx(
            "board-composer surface-panel surface-radius-md relative",
            showWorking && "is-working",
            dragOver && "is-drop-target"
          )}
          data-tour="composer"
          data-thinking-state={showWorking ? "waiting" : "idle"}
        >
          <ComposerLayout role="full">
            <HeightGlide snap={false} pin="end">
              <ComposerPrelude>
                <ComposerBanners
                  sessionId={sessionId}
                  editing={Boolean(editingId)}
                  cancelEdit={cancelEdit}
                  replyTo={replyTo}
                  setReplyTo={setReplyTo}
                  answer={answer}
                  attachments={
                    hasAttachments
                      ? {
                          images: pendingImages,
                          files: pendingFiles,
                          removeImage: removePendingImage,
                          removeFile: removePendingFile
                        }
                      : null
                  }
                  status={
                    attachmentPendingCount > 0 || attachmentError || answer.error
                      ? {
                          alert: Boolean(attachmentError || answer.error),
                          text: attachmentError ?? answer.error ?? "Attaching files…"
                        }
                      : null
                  }
                />
              </ComposerPrelude>
            </HeightGlide>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(event) => {
                void attachFiles(event.target.files);
                event.target.value = "";
              }}
            />
            <HeightGlide snap={false} pin="start" motion="fast">
              <div ref={bodyRef} className="board-composer__body">
                <ComposerInputRow>
                  <RichTextField
                    ref={inputRef}
                    id="message-input"
                    data-tour="prompts"
                    aria-label="Message Arden"
                    empty={draft.length === 0}
                    placeholder={dragOver ? "Drop files here" : inputPlaceholder}
                    completion={history.completion}
                    onClick={(e) => {
                      if (!(e.target instanceof Element)) return;
                      const ref = e.target.closest<HTMLElement>("[data-reference-href]");
                      const destination = parseAppDestinationHref(ref?.dataset.referenceHref);
                      if (destination) void navigateToAppDestinationRef(destination);
                      const token = e.target.closest<HTMLElement>("[data-mention]");
                      if (token?.dataset.mention) void viewSkill(token.dataset.mention);
                    }}
                    onInput={(e) => {
                      const el = e.currentTarget;
                      const text = serializeEditor(el);
                      const at = caretOffset(el);
                      const native = e.nativeEvent;
                      if (
                        native.inputType === INPUT_EVENT_TYPE.insertText &&
                        native.data &&
                        /\s/.test(native.data)
                      ) {
                        const match = /\/([a-z][a-z0-9-]{0,47})\s$/.exec(text.slice(0, at));
                        if (
                          match &&
                          (match.index === 0 || /\s/.test(text.charAt(match.index - 1)))
                        ) {
                          const skill = skills.find((s) => s.name === match[1]);
                          if (skill) {
                            insertMention(el, match.index, at, skill);
                            setDraft(serializeEditor(el));
                            setCaret(caretOffset(el));
                            return;
                          }
                        }
                      }
                      typeDraft(text);
                      setCaret(at);
                    }}
                    onBlur={flushDraft}
                    onBeforeInput={(e) => {
                      const native = e.nativeEvent;
                      if (native.inputType === INPUT_EVENT_TYPE.insertParagraph) {
                        e.preventDefault();
                        document.execCommand("insertLineBreak");
                      }
                    }}
                    onCopy={(e) => {
                      const sel = window.getSelection();
                      if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return;
                      e.preventDefault();
                      e.clipboardData.setData(
                        "text/plain",
                        serializeEditor(sel.getRangeAt(0).cloneContents())
                      );
                    }}
                    onCut={(e) => {
                      const sel = window.getSelection();
                      if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return;
                      e.preventDefault();
                      e.clipboardData.setData(
                        "text/plain",
                        serializeEditor(sel.getRangeAt(0).cloneContents())
                      );
                      document.execCommand("delete");
                    }}
                    onKeyDown={(e) =>
                      handleComposerKey(e, {
                        history,
                        answer,
                        pickerOpen,
                        filteredCommands,
                        pickerNav,
                        applyPickerSelection,
                        dismissPicker: picker.dismiss,
                        replyTo,
                        setReplyTo,
                        editingId,
                        queueEdit,
                        hasContent,
                        cancelEdit,
                        running,
                        inputRef,
                        editQueuedMessage,
                        submit
                      })
                    }
                    onPaste={(e) =>
                      pasteIntoComposer(e, selectPendingFiles(useStore.getState()), attachFiles)
                    }
                    className="board-composer__input board-composer__editor min-w-0 flex-1 p-0 text-ink"
                  />
                </ComposerInputRow>
                {toolbar}
              </div>
            </HeightGlide>
          </ComposerLayout>
        </form>
      </ComposerWrap>
    </ComposerStack>
  );
}
