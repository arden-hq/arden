import { useMutationState } from "@/hooks/useMutationState";
import { CHAT_MESSAGE_MAX_LENGTH, canDenyApprovalByReply } from "@arden-hq/protocol/chat";
import { attempt } from "@arden-hq/std/attempt";
import { sessionById } from "@/stores/session-sets";
import { useViewStore } from "@/stores/view";
import {
  filterEntityReferences,
  REFERENCE_LABELS,
  referenceAddress
} from "@/lib/navigation/entityReferences";
import { navigateToAppDestinationRef } from "@/actions/navigation";
import { parseAppDestinationHref } from "@/lib/navigation/appDestination";
import { useEntityReferences } from "../lib/useEntityReferences";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence } from "motion/react";
import { ComposerStatusLine } from "@/features/chat/components/ComposerStatusLine";
import clsx from "clsx";
import { useComposerLayout } from "@/features/chat/hooks/useComposerLayout";
import { useComposerDraft } from "@/features/chat/hooks/useComposerDraft";
import { useStore } from "@/stores";
import {
  composerDraftKey,
  draftFor,
  selectAnswerSentFrom,
  selectDraft,
  selectDraftAt,
  selectDraftRecipe,
  selectPendingFiles,
  selectPendingImages,
  selectReplyTo
} from "@/stores/composer-draft";
import { viewSkill } from "@/actions/skills";
import {
  cancelQueuedMessage,
  enqueueMessage,
  sendMessage,
  steerMessage,
  stopRun
} from "@/actions/messages";
import { parseBuiltinCommand, runBuiltinCommand } from "@/actions/builtins";
import { QueueCard } from "@/features/chat/components/QueueCard";
import { CommandPicker } from "@/features/chat/components/CommandPicker";
import { selectComposerPlaceholder } from "@/features/chat/lib/emptyChat";
import { useServiceOutage } from "@/lib/desktop/serviceScreen";
import { ComposerEditingBanner } from "@/features/chat/components/ComposerEditingBanner";
import {
  ComposerAnswerBanner,
  ComposerReplyBanner
} from "@/features/chat/components/ComposerReplyBanner";
import { QuestionDock } from "@/features/chat/components/QuestionDock";
import { useComposerAnswer } from "@/features/chat/hooks/useComposerAnswer";
import { ComposerTerminalNote } from "@/features/chat/terminal/ComposerTerminalNote";
import { ComposerLimitBanner } from "@/features/chat/components/ComposerLimitBanner";
import { useChatLimitState } from "@/features/chat/components/useChatLimitState";
import { ComposerImageStrip } from "@/features/chat/components/ComposerImageStrip";
import { HeightGlide } from "@/components/ui/HeightGlide";
import { RichTextField } from "@/components/ui/RichTextField";
import { ComposerToolbar, type ComposerAction } from "@/features/chat/components/ComposerToolbar";
import { ComposerDictation } from "@/features/chat/components/ComposerDictation";
import { useDictation } from "@/features/chat/hooks/useDictation";
import { speechBridge } from "@/lib/desktop/bridge";
import { IS_DESKTOP_MAC } from "@/lib/dom/platform";
import { useListNav } from "@/hooks/useListNav";
import {
  filterCommands,
  mentionEntries,
  useChatTargetList,
  useCommandList,
  type CommandEntry
} from "@/features/chat/lib/commands";
import {
  draftOfMessage,
  mentionQueryAt,
  withAttachedFiles
} from "@/features/chat/lib/composerHelpers";
import { pasteIntoComposer, readAttachments } from "@/features/chat/lib/composerAttachments";
import { usePromptHistory } from "@/features/chat/hooks/usePromptHistory";
import { carriesDragPayload, readDragPayload } from "@/lib/dom/drag";
import {
  caretOffset,
  insertChatMention,
  insertEntityReference,
  insertMention,
  renderDraft,
  serializeEditor
} from "@/features/chat/lib/mentionEditor";
import { placeCaretAtEnd } from "@/lib/dom/caret";
import { editMessage, previousComposerEdit } from "@/features/chat/lib/messageActions";
import { holdForBlank, jumpToBlank, selectFirstBlank } from "@/features/chat/lib/recipeBlanks";
import { QUEUE_CAP } from "@/stores/queue-cap";
import { useDepsChanged } from "@/hooks/useDepsChanged";
import {
  ComposerInputRow,
  ComposerLayout,
  ComposerPrelude,
  ComposerStack,
  ComposerWrap
} from "@/components/layout/ComposerLayout";

export function Composer() {
  const sessionId = useStore((state) => state.currentSessionId);
  return <SessionComposer key={sessionId ?? "new-chat"} sessionId={sessionId} />;
}

function SessionComposer({ sessionId }: { sessionId: string | null }) {
  const mounted = useRef(true);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const { draft, typeDraft, writeDraft: setDraft, flushDraft } = useComposerDraft(sessionId);
  const running = useStore((s) => s.running);
  const connected = useStore((s) => s.connected);
  const thinkingIntensity = useStore((s) => s.prefs.thinkingIntensity);
  const editingId = useStore((s) => s.editingId);
  const setEditingId = useStore((s) => s.setEditingId);
  const replyTo = useStore(selectReplyTo);
  const setReplyTo = useStore((s) => s.setReplyTo);
  const pickerOpen = useViewStore((s) => s.commandPickerOpen);
  const pickerIndex = useViewStore((s) => s.commandPickerIndex);
  const setPickerOpen = useViewStore((s) => s.setCommandPickerOpen);
  const setPickerIndex = useViewStore((s) => s.setCommandPickerIndex);
  const skills = useStore((s) => s.skills);
  const sessions = useStore((s) => s.sessions);
  const pendingImages = useStore(selectPendingImages);
  const appendDraftImages = useStore((s) => s.appendDraftImages);
  const pendingFiles = useStore(selectPendingFiles);
  const appendDraftFiles = useStore((s) => s.appendDraftFiles);
  const removePendingFile = useStore((s) => s.removePendingFile);
  const patchComposerDraft = useStore((s) => s.patchComposerDraft);
  const removePendingImage = useStore((s) => s.removePendingImage);
  const clearPendingImages = useStore((s) => s.clearPendingImages);
  const outage = useServiceOutage();
  const idlePlaceholder = useStore(selectComposerPlaceholder);
  const placeholder = outage ? "Message Arden — sends when it’s back" : idlePlaceholder;
  const queuedCount = useStore((s) => s.queuedMessages.length);
  const answer = useComposerAnswer(sessionId);
  const inputPlaceholder = answer.active ? "Write your answer" : placeholder;
  const formRef = useRef<HTMLFormElement>(null);
  const queueFull = queuedCount >= QUEUE_CAP;
  const inputRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const canDictate = IS_DESKTOP_MAC && speechBridge() !== undefined;
  const dictation = useDictation(inputRef, { enabled: canDictate });
  const fileInputRef = useRef<HTMLInputElement>(null);
  const attachmentTasksRef = useRef(0);
  const attachmentFailedRef = useRef(false);
  const pendingSubmitRef = useRef<"queue" | "steer" | null>(null);
  const [attachmentPendingCount, setAttachmentPendingCount] = useState(0);
  const { error: attachmentError, fail: setAttachmentError } = useMutationState();

  const heldBlankRef = useRef<HTMLElement | undefined>(undefined);
  const draftRecipe = useStore(selectDraftRecipe);

  const [caret, setCaret] = useState(0);
  const mention = useMemo(() => mentionQueryAt(draft, caret), [draft, caret]);
  const query = mention?.query ?? null;
  const allCommands = useCommandList();
  const chatTargets = useChatTargetList(mention?.trigger === "@" ? (query ?? "") : "");
  const entitySearch = useEntityReferences(mention?.trigger === "@");
  const referenceTargets = useMemo(
    (): CommandEntry[] =>
      filterEntityReferences(entitySearch.entries, query ?? "").map((reference) => ({
        kind: "reference",
        name: reference.label,
        description: `${REFERENCE_LABELS[reference.kind]}, ${referenceAddress(reference)}`,
        reference
      })),
    [entitySearch.entries, query]
  );
  const filteredCommands = useMemo(() => {
    if (query === null) return [];
    if (mention?.trigger === "@") {
      return mentionEntries(
        referenceTargets,
        filterCommands(allCommands, query).filter((entry) => entry.kind === "skill"),
        chatTargets
      );
    }
    const matches = filterCommands(allCommands, query);
    return mention !== null && mention.start > 0
      ? matches.filter((entry) => entry.kind === "skill")
      : matches;
  }, [allCommands, referenceTargets, chatTargets, mention, query]);

  const history = usePromptHistory({ draft, caret, blocked: pickerOpen, setDraft });
  const dismissedQueryRef = useRef<string | null>(null);

  useEffect(() => {
    if (query === null) {
      dismissedQueryRef.current = null;
      if (pickerOpen) setPickerOpen(false);
      return;
    }
    if (query === dismissedQueryRef.current) {
      if (pickerOpen) setPickerOpen(false);
      return;
    }
    if (filteredCommands.length === 0 && mention?.trigger !== "@") {
      if (pickerOpen) setPickerOpen(false);
      return;
    }
    if (!pickerOpen) setPickerOpen(true);
  }, [query, mention?.trigger, filteredCommands.length, pickerOpen, setPickerOpen]);

  const hasDraft = draft.trim().length > 0;
  const hasAttachments = pendingImages.length > 0 || pendingFiles.length > 0;
  const hasContent = hasDraft || hasAttachments;
  const limit = useChatLimitState();
  const disabled = outage || !connected || !hasContent || attachmentPendingCount > 0;
  const runningContentAction: ComposerAction = replyTo === null ? "queue" : "steer";
  const runningAction: ComposerAction = hasContent ? runningContentAction : "stop";
  const localCommand = !editingId && !hasAttachments && parseBuiltinCommand(draft);
  const composerAction: ComposerAction =
    running && !answer.active && !localCommand ? runningAction : "send";

  const [working, setWorking] = useState(false);
  const runningChanged = useDepsChanged([running]);
  if (runningChanged) setWorking(false);
  const showWorking = running && working;
  useEffect(() => {
    if (!running) return;
    const id = window.setTimeout(() => setWorking(true), 350);
    return () => window.clearTimeout(id);
  }, [running]);

  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    if (serializeEditor(el) === draft) return;
    renderDraft(el, draft, skills, sessions, draftRecipe === null ? "none" : "recipe");
    if (document.activeElement === el) placeCaretAtEnd(el);
  }, [draft, draftRecipe, skills, sessions]);

  const measureLayout = useComposerLayout({ bodyRef });
  useLayoutEffect(measureLayout, [measureLayout, draft, draftRecipe, skills, sessions]);

  useEffect(() => {
    const handler = () => {
      const el = inputRef.current;
      if (!el || document.activeElement !== el) return;
      setCaret(caretOffset(el));
    };
    document.addEventListener("selectionchange", handler);
    return () => document.removeEventListener("selectionchange", handler);
  }, []);

  const [dragOver, setDragOver] = useState(false);

  function applyRecipe(name: string, prompt: string) {
    setDraft(prompt);
    patchComposerDraft(composerDraftKey(sessionId), { recipe: name });
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el) return;
      el.focus({ preventScroll: true });
      selectFirstBlank(el);
      setCaret(caretOffset(el));
    });
  }

  function applyPickerSelection(entry: CommandEntry) {
    setPickerOpen(false);
    const el = inputRef.current;

    if (entry.kind === "builtin") {
      setDraft("");
      void runBuiltinCommand(entry.name, "");
      return;
    }
    if (entry.kind === "recipe") {
      if (entry.recipe) applyRecipe(entry.recipe.name, entry.recipe.recipe.prompt);
      return;
    }

    if (entry.kind === "reference") {
      if (!entry.reference || !el || mention === null) return;
      insertEntityReference(el, mention.start, caret, entry.reference);
      setDraft(serializeEditor(el));
      setCaret(caretOffset(el));
      return;
    }
    if (entry.kind === "chat") {
      if (!entry.session || !el || mention === null) return;
      insertChatMention(el, mention.start, caret, entry.session);
      setDraft(serializeEditor(el));
      setCaret(caretOffset(el));
      return;
    }
    const skill = skills.find((s) => s.name === entry.name);
    if (!skill || !el || mention === null) return;
    insertMention(el, mention.start, caret, skill);
    setDraft(serializeEditor(el));
    setCaret(caretOffset(el));
  }

  const pickerNav = useListNav(
    filteredCommands.length,
    (i) => {
      const entry = filteredCommands[i];
      if (entry) applyPickerSelection(entry);
    },
    { index: pickerIndex, setIndex: setPickerIndex }
  );

  function submit(delivery: "queue" | "steer" = "queue") {
    if (attachmentTasksRef.current > 0) {
      pendingSubmitRef.current = delivery;
      return;
    }
    flushDraft();
    const snapshot = useStore.getState();
    const files = selectPendingFiles(snapshot);
    const text = withAttachedFiles(selectDraft(snapshot), files);
    if (text.trim().length > CHAT_MESSAGE_MAX_LENGTH) {
      setAttachmentError("Message is too long. Shorten it or attach the text as a file.");
      return;
    }
    const images = selectPendingImages(snapshot);
    const replyTo = selectReplyTo(snapshot);
    const recipe = selectDraftRecipe(snapshot);
    const attached = files.length > 0 || images.length > 0 || replyTo !== null;
    const sent = { images, sentFrom: selectAnswerSentFrom(snapshot, attached) };
    if (!text.trim() && images.length === 0) return;
    const visibleApproval =
      snapshot.visibleApproval?.sessionId === snapshot.currentSessionId
        ? snapshot.visibleApproval
        : null;
    const approval = snapshot.pendingApprovals.find(
      (pending) =>
        pending.runId === visibleApproval?.runId && pending.toolId === visibleApproval?.toolId
    );
    const reason = selectDraft(snapshot).trim();
    if (
      !snapshot.editingId &&
      visibleApproval &&
      (approval === undefined || canDenyApprovalByReply(approval)) &&
      reason &&
      !parseBuiltinCommand(reason)
    ) {
      const key = composerDraftKey(snapshot.currentSessionId);
      patchComposerDraft(key, { text: "" });
      void steerMessage(reason, {
        approvalReply: { runId: visibleApproval.runId, toolId: visibleApproval.toolId }
      }).then((accepted) => {
        if (!accepted && !draftFor(useStore.getState(), key).text.trim())
          patchComposerDraft(key, { text: selectDraft(snapshot) });
      });
      return;
    }
    if (answer.active) {
      if (!text.trim()) return;
      const key = composerDraftKey(snapshot.currentSessionId);
      patchComposerDraft(key, { text: "", files: [] });
      answer.send(text.trim(), () =>
        patchComposerDraft(key, { text: selectDraft(snapshot), files })
      );
      return;
    }
    const key = composerDraftKey(snapshot.currentSessionId);
    const command = parseBuiltinCommand(text);
    if (!snapshot.editingId && images.length === 0 && files.length === 0 && command) {
      void runBuiltinCommand(command.name, command.args);
      patchComposerDraft(key, { text: "", replyTo: null, files: [] });
      setPickerOpen(false);
      return;
    }
    const isRunning = snapshot.running;
    const isQueueFull = snapshot.queuedMessages.length >= QUEUE_CAP;
    if (isRunning && delivery === "queue" && isQueueFull) return;

    patchComposerDraft(key, { text: "", replyTo: null, files: [] });
    clearPendingImages();
    setPickerOpen(false);
    if (sent.sentFrom === undefined) history.remember(reason);

    if (snapshot.editingId) {
      void sendMessage(text, { images, editDraft: draftFor(snapshot, key) });
      return;
    }

    if (isRunning) {
      void (delivery === "steer" || replyTo !== null
        ? steerMessage(text, { ...sent, ...(replyTo === null ? {} : { replyTo }) })
        : enqueueMessage(text, sent));
      inputRef.current?.focus({ preventScroll: true });
    } else {
      void sendMessage(text, {
        ...sent,
        ...(replyTo === null ? {} : { replyTo }),
        ...(recipe === null ? {} : { recipe })
      });
    }
  }

  function cancelEdit() {
    setEditingId(null);
    setDraft("");
    clearPendingImages();
    patchComposerDraft(composerDraftKey(sessionId), { files: [] });
  }

  const editQueuedMessage = useCallback(
    (message: import("@/stores").QueuedMessage) => {
      const queued = draftOfMessage(message.text, message.images);
      cancelQueuedMessage(message.clientId);
      patchComposerDraft(composerDraftKey(sessionId), {
        text: queued.text,
        files: queued.files,
        images: queued.images
      });
      requestAnimationFrame(() => {
        const el = inputRef.current;
        if (!el) return;
        el.focus({ preventScroll: true });
        placeCaretAtEnd(el);
      });
    },
    [patchComposerDraft, sessionId]
  );

  async function attachFiles(source: FileList | File[] | { text: string } | null) {
    if (!source) return;
    const pasted = "text" in source ? source : undefined;
    const files = "text" in source ? [source] : Array.from(source);
    if (files.length === 0) return;
    if (attachmentTasksRef.current === 0) {
      attachmentFailedRef.current = false;
      setAttachmentError(null);
    }
    attachmentTasksRef.current += 1;
    setAttachmentPendingCount(attachmentTasksRef.current);
    const apply = (read: Awaited<ReturnType<typeof readAttachments>>) => {
      const key = composerDraftKey(sessionId);
      if (read.images.length > 0) appendDraftImages(key, read.images);
      if (read.files.length > 0) appendDraftFiles(key, read.files);
      if (read.failure !== undefined && pasted !== undefined) {
        if (mounted.current) flushDraft();
        const current = selectDraftAt(useStore.getState(), key);
        patchComposerDraft(key, { text: current ? `${current}\n\n${pasted.text}` : pasted.text });
      }
      if (!mounted.current) return;
      if (read.failure !== undefined) {
        attachmentFailedRef.current = true;
        pendingSubmitRef.current = null;
        setAttachmentError(read.failure);
      }
    };
    const settle = () => {
      attachmentTasksRef.current -= 1;
      if (mounted.current) setAttachmentPendingCount(attachmentTasksRef.current);
      if (mounted.current && attachmentTasksRef.current === 0 && !attachmentFailedRef.current) {
        const pendingDelivery = pendingSubmitRef.current;
        pendingSubmitRef.current = null;
        if (pendingDelivery)
          queueMicrotask(() => {
            if (mounted.current && useStore.getState().currentSessionId === sessionId)
              submit(pendingDelivery);
          });
      }
    };
    await attempt(() => readAttachments(files))
      .then(apply)
      .finally(settle);
  }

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
            referenceTargets={referenceTargets}
            loading={entitySearch.loading}
            error={entitySearch.error}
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
                if (item.kind === "chat") {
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
            // Controls and the editor itself keep their own press. React
            // bubbles through portals, so a press inside a popup the toolbar
            // opened (the model picker's effort slider, its model rows)
            // arrives here too; it is not the panel's, and pulling focus to
            // the editor would close that popup under the hand.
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
          data-thinking-intensity={thinkingIntensity}
          data-thinking-state={showWorking ? "waiting" : "idle"}
        >
          <ComposerLayout role="full">
            <HeightGlide snap={false} pin="end">
              <ComposerPrelude>
                <AnimatePresence initial={false}>
                  {editingId && (
                    <ComposerEditingBanner key="editing-banner" onCancel={cancelEdit} />
                  )}
                </AnimatePresence>
                <AnimatePresence initial={false}>
                  {limit.state.kind !== "clear" && (
                    <ComposerLimitBanner key="limit-banner" state={limit.state} now={limit.now} />
                  )}
                </AnimatePresence>
                <AnimatePresence initial={false}>
                  {sessionId !== null && (
                    <ComposerTerminalNote key="terminal-note" sessionId={sessionId} />
                  )}
                </AnimatePresence>
                <AnimatePresence initial={false}>
                  {replyTo && (
                    <ComposerReplyBanner
                      key="reply-banner"
                      replyTo={replyTo}
                      onCancel={() => setReplyTo(null)}
                    />
                  )}
                </AnimatePresence>
                <AnimatePresence initial={false}>
                  {answer.active && (
                    <ComposerAnswerBanner key="answer-banner" onCancel={answer.stop} />
                  )}
                </AnimatePresence>
                <AnimatePresence initial={false}>
                  {hasAttachments && (
                    <ComposerImageStrip
                      key="pending-images"
                      images={pendingImages}
                      onRemove={removePendingImage}
                      files={pendingFiles}
                      onRemoveFile={removePendingFile}
                    />
                  )}
                </AnimatePresence>
                <AnimatePresence initial={false}>
                  {(attachmentPendingCount > 0 || attachmentError || answer.error) && (
                    <ComposerStatusLine
                      key="attachment-status"
                      alert={Boolean(attachmentError || answer.error)}
                      text={attachmentError ?? answer.error ?? "Attaching files…"}
                    />
                  )}
                </AnimatePresence>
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
            <HeightGlide snap={false} pin="start">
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
                        native.inputType === "insertText" &&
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
                      if (native.inputType === "insertParagraph") {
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
                    onKeyDown={(e) => {
                      if (history.onKeyDown(e)) return;
                      if (e.key === "Escape" && !pickerOpen && answer.active) {
                        e.preventDefault();
                        answer.stop();
                        return;
                      }
                      if (e.key === "Escape" && !pickerOpen && replyTo !== null) {
                        e.preventDefault();
                        setReplyTo(null);
                        return;
                      }
                      if (e.key === "Escape" && !pickerOpen && editingId) {
                        e.preventDefault();
                        cancelEdit();
                        return;
                      }
                      if (e.key === "Escape" && !pickerOpen && running) {
                        e.preventDefault();
                        void stopRun();
                        return;
                      }
                      if (pickerOpen && filteredCommands.length === 0) {
                        if (e.key === "Escape") {
                          e.preventDefault();
                          dismissedQueryRef.current = query;
                          setPickerOpen(false);
                          return;
                        }
                        if (e.key === "Enter" && !e.shiftKey) {
                          e.preventDefault();
                          return;
                        }
                      }
                      if (pickerOpen && filteredCommands.length > 0) {
                        if (e.key === "Tab") {
                          e.preventDefault();
                          const selection = filteredCommands[pickerIndex];
                          if (selection) applyPickerSelection(selection);
                          return;
                        }
                        if (e.key === "Escape") {
                          e.preventDefault();
                          dismissedQueryRef.current = query;
                          setPickerOpen(false);
                          return;
                        }
                        if (
                          e.key === "ArrowDown" ||
                          e.key === "ArrowUp" ||
                          (e.key === "Enter" &&
                            !e.shiftKey &&
                            !e.metaKey &&
                            !e.ctrlKey &&
                            !e.altKey)
                        ) {
                          pickerNav.onKeyDown(e);
                          return;
                        }
                      }
                      if (
                        e.key === "Tab" &&
                        !e.altKey &&
                        !e.metaKey &&
                        !e.ctrlKey &&
                        inputRef.current &&
                        jumpToBlank(inputRef.current, e.shiftKey ? "previous" : "next")
                      ) {
                        e.preventDefault();
                        setCaret(caretOffset(inputRef.current));
                        return;
                      }
                      if (
                        !pickerOpen &&
                        e.key === "ArrowUp" &&
                        !e.shiftKey &&
                        !e.altKey &&
                        !e.metaKey &&
                        !e.ctrlKey &&
                        !answer.active &&
                        replyTo === null &&
                        inputRef.current &&
                        serializeEditor(inputRef.current).trim() === ""
                      ) {
                        const previous = previousComposerEdit(useStore.getState());
                        if (previous) {
                          e.preventDefault();
                          if (previous.kind === "queued") editQueuedMessage(previous.message);
                          else editMessage(previous.id);
                          return;
                        }
                      }
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        const el = inputRef.current;
                        heldBlankRef.current = el
                          ? holdForBlank(el, heldBlankRef.current)
                          : undefined;
                        if (el && heldBlankRef.current) {
                          setCaret(caretOffset(el));
                          return;
                        }
                        submit((e.metaKey || e.ctrlKey) && running ? "steer" : "queue");
                      }
                    }}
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
