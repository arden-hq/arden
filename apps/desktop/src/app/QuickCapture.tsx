import { useCallback, useEffect, useRef, useState } from "react";
import { sessionById } from "@/stores/session-sets";
import { InlineError } from "@/components/ui/InlineError";
import { quickCaptureBridge } from "@/lib/desktop/bridge";
import { ArrowUp, ChevronDown, Plus } from "@/components/icons";
import { ChoiceCheck } from "@/components/ui/ChoiceCheck";
import { motion } from "motion/react";
import { Button } from "@/components/ui/Button";
import { Collapse } from "@/components/ui/Collapse";
import { ListRow } from "@/components/ui/ListRow";
import { ComposerInputRow, ComposerLayout } from "@/components/layout/ComposerLayout";
import { ComposerControls } from "@/components/layout/ComposerControls";
import { PlainTextField } from "@/components/ui/PlainTextField";
import { selectContents } from "@/lib/dom/caret";
import { ICON } from "@/lib/theme/icons";
import { useMutationState } from "@/hooks/useMutationState";
import { useThemeEffect } from "@/hooks/useThemeEffect";
import { useCornerProfileEffect } from "@/hooks/useCornerProfileEffect";
import {
  POSE_SHEET_IN,
  POSE_SHEET_OUT,
  POSE_SHEET_VISIBLE,
  SHEET_ENTER_TRANSITION,
  SHEET_EXIT_TRANSITION
} from "@/lib/motion/tokens";
import { sendChatMessageApi } from "@/api/chat";
import { createSessionApi, listRecentPrimarySessionsApi } from "@/api/sessions";
import type { SessionListItem } from "@/api/types";
import { useStore } from "@/stores";
import { MotionPolicy } from "@/components/MotionPolicy";
import { useReduceMotionPref } from "@/hooks/useReduceMotion";
import { loadPrefs } from "@/stores/prefs";
import { chatName, isConversationSession } from "@/domain/chat/sessionPresentation";

type Phase = "compose" | "exit-submit" | "exit-cancel";

const MAX_PICKER_SESSIONS = 6;
const DELIVERY_ERROR = "Couldn’t send. Try again.";
interface PickerItem {
  sessionId: string | null;
  label: string;
}

export function QuickCapture() {
  useReduceMotionPref();
  useThemeEffect();
  useCornerProfileEffect();

  const [text, setText] = useState("");
  const [phase, setPhase] = useState<Phase>("compose");
  const {
    busy: submitting,
    error: deliveryError,
    run: runSend,
    reset: clearDeliveryError
  } = useMutationState();
  const [summonId, setSummonId] = useState(0);
  const [sessions, setSessions] = useState<SessionListItem[]>([]);
  const [target, setTarget] = useState<SessionListItem | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerIndex, setPickerIndex] = useState(0);
  const inputRef = useRef<HTMLDivElement>(null);
  const retrySessionIdRef = useRef<string | null>(null);
  const submissionRef = useRef<{
    sessionId: string;
    message: string;
    clientId: string;
  } | null>(null);

  const items: PickerItem[] = [
    { sessionId: null, label: "New chat" },
    ...sessions.map((s) => ({ sessionId: s.session_id, label: chatName(s) }))
  ];

  const closePicker = useCallback(() => setPickerOpen(false), []);

  const openPicker = () => {
    setPickerIndex(
      Math.max(
        0,
        items.findIndex((i) => i.sessionId === (target?.session_id ?? null))
      )
    );
    setPickerOpen(true);
  };

  useEffect(() => {
    const present = () => {
      useStore.setState({ prefs: loadPrefs() });
      setPhase("compose");
      clearDeliveryError();
      setPickerOpen(false);
      setSummonId((n) => n + 1);
      void (async () => {
        try {
          const list = await listRecentPrimarySessionsApi(60);
          setSessions(list.filter(isConversationSession).slice(0, MAX_PICKER_SESSIONS));
        } catch {
          setSessions([]);
        }
      })();
    };
    present();
    return quickCaptureBridge().onSummon(present);
  }, [clearDeliveryError]);

  // Focus is genuinely racy in a non-activating panel: the window becomes
  // key before Chromium marks the page focused, so a single .select() can
  // land in a still-unfocused document and the keystrokes die before the
  // field. Retry across frames until focus actually sticks.
  useEffect(() => {
    let raf = 0;
    let tries = 0;
    const attempt = () => {
      const el = inputRef.current;
      if (el) {
        window.focus();
        selectContents(el);
        if (document.hasFocus() && document.activeElement === el) return;
      }
      tries = tries + 1;
      if (tries < 60) raf = requestAnimationFrame(attempt);
    };
    raf = requestAnimationFrame(attempt);
    return () => cancelAnimationFrame(raf);
  }, [summonId]);

  const onSubmit = useCallback(async () => {
    const trimmed = text.trim();
    if (!trimmed || phase !== "compose" || submitting) return;
    const candidateClientId = crypto.randomUUID();
    const deliver = async () => {
      let sessionId = target?.session_id ?? retrySessionIdRef.current;
      if (!sessionId) {
        const created = await createSessionApi({ space_id: null });
        sessionId = created.session_id;
        retrySessionIdRef.current = sessionId;
      }
      const previous = submissionRef.current;
      const clientId =
        previous?.sessionId === sessionId && previous.message === trimmed
          ? previous.clientId
          : candidateClientId;
      submissionRef.current = { sessionId, message: trimmed, clientId };
      await sendChatMessageApi({
        message: trimmed,
        sessionId,
        clientId,
        capture: "quick"
      });
      setPhase("exit-submit");
    };
    await runSend(deliver, () => DELIVERY_ERROR);
  }, [text, target, phase, submitting, runSend]);

  const onClose = useCallback(() => {
    if (phase !== "compose" || submitting) return;
    if (pickerOpen) {
      closePicker();
      return;
    }
    setPhase("exit-cancel");
  }, [phase, submitting, pickerOpen, closePicker]);

  // Esc arrives via IPC: AppKit consumes the key at the NSPanel layer
  // before the DOM ever sees it, so main claims it as a global shortcut
  // while the panel is visible and signals us instead.
  useEffect(() => quickCaptureBridge().onDismiss(onClose), [onClose]);

  const choosePickerItem = useCallback(
    (item: PickerItem) => {
      const nextTarget = item.sessionId ? (sessionById(sessions, item.sessionId) ?? null) : null;
      const destinationChanged =
        item.sessionId === null
          ? target !== null
          : item.sessionId !== (target?.session_id ?? retrySessionIdRef.current);
      setTarget(nextTarget);
      if (destinationChanged) {
        retrySessionIdRef.current = null;
        submissionRef.current = null;
      }
      closePicker();
      inputRef.current?.focus();
    },
    [sessions, target, closePicker]
  );

  const onCardAnimationComplete = useCallback(() => {
    if (phase === "compose") return;
    setText("");
    setTarget(null);
    retrySessionIdRef.current = null;
    submissionRef.current = null;
    void quickCaptureBridge().close();
  }, [phase]);

  const exiting = phase !== "compose";

  return (
    <MotionPolicy>
      <div
        className="quick-capture-root grid min-h-screen items-end px-6 pt-2 pb-9"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) void quickCaptureBridge().close();
        }}
      >
        <motion.div
          key={summonId}
          initial={POSE_SHEET_IN}
          animate={exiting ? POSE_SHEET_OUT : POSE_SHEET_VISIBLE}
          transition={exiting ? SHEET_EXIT_TRANSITION : SHEET_ENTER_TRANSITION}
          onAnimationComplete={onCardAnimationComplete}
          className="quick-capture-card surface-sheet flex flex-col overflow-hidden rounded-panel"
        >
          <div className="flex flex-col">
            <Collapse open={pickerOpen} mode="height">
              <div
                className="border-b border-line px-1.5 py-1.5"
                role="listbox"
                aria-label="Destination chat"
              >
                {items.map((item, index) => (
                  <ListRow
                    key={item.sessionId ?? "new"}
                    as="button"
                    role="option"
                    aria-selected={(target?.session_id ?? null) === item.sessionId}
                    tabIndex={pickerOpen ? 0 : -1}
                    onClick={() => choosePickerItem(item)}
                    onMouseEnter={() => setPickerIndex(index)}
                    selected={index === pickerIndex}
                    quiet={index !== pickerIndex}
                    lead={<>{item.sessionId === null && <Plus size={ICON.XS} />}</>}
                    label={item.label}
                    end={
                      (target?.session_id ?? null) === item.sessionId
                        ? { kind: "value", node: <ChoiceCheck /> }
                        : undefined
                    }
                  />
                ))}
              </div>
            </Collapse>
            <ComposerLayout role="capture">
              {deliveryError && <InlineError>{deliveryError}</InlineError>}
              <ComposerInputRow>
                <PlainTextField
                  ref={inputRef}
                  value={text}
                  onValueChange={(next) => {
                    setText(next);
                    clearDeliveryError();
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Tab" && !e.metaKey && !e.ctrlKey && !e.altKey) {
                      e.preventDefault();
                      if (pickerOpen) closePicker();
                      else openPicker();
                      return;
                    }
                    if (pickerOpen && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
                      e.preventDefault();
                      const delta = e.key === "ArrowDown" ? 1 : -1;
                      setPickerIndex((index) => (index + delta + items.length) % items.length);
                      return;
                    }
                    if (e.key !== "Enter") return;
                    if (e.shiftKey && !e.metaKey && !e.ctrlKey) return;
                    e.preventDefault();
                    if (!pickerOpen) {
                      void onSubmit();
                      return;
                    }
                    const item = items[pickerIndex];
                    if (item) choosePickerItem(item);
                  }}
                  placeholder="What needs attention?"
                  spellCheck={false}
                  autoCorrect="off"
                  autoCapitalize="off"
                  readOnly={exiting || submitting}
                  aria-busy={submitting}
                  aria-label="Capture message"
                  className="board-composer__input board-composer__plain-input min-w-0 flex-1 text-ink"
                />
                <ComposerControls start={undefined}>
                  <Button
                    variant="ghost"
                    active={pickerOpen}
                    trailingIcon={ChevronDown}
                    onClick={() => (pickerOpen ? closePicker() : openPicker())}
                    disabled={exiting || submitting}
                    aria-haspopup="listbox"
                    aria-expanded={pickerOpen}
                    aria-label="Choose destination Chat"
                    className="max-w-48 min-w-0"
                  >
                    <span className="truncate">{target ? chatName(target) : "New chat"}</span>
                  </Button>
                  <button
                    type="button"
                    onClick={() => void onSubmit()}
                    disabled={exiting || submitting || !text.trim()}
                    aria-label="Send"
                    title="Send"
                    className="board-composer__send hover:opacity-90 active:scale-[0.97]"
                  >
                    <ArrowUp size={ICON.LG} />
                  </button>
                </ComposerControls>
              </ComposerInputRow>
            </ComposerLayout>
          </div>
        </motion.div>
      </div>
    </MotionPolicy>
  );
}
