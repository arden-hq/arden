import type { KeyboardEvent, RefObject } from "react";
import type { ChatReplyContext } from "@arden-hq/protocol/chat";
import type { CommandEntry } from "@/features/chat/lib/commands";
import { serializeEditor } from "@/features/chat/lib/mentionEditor";
import {
  COMPOSER_EDIT_KIND,
  editMessage,
  previousComposerEdit
} from "@/features/chat/lib/messageActions";
import { withoutQuote } from "@/features/chat/lib/replyQuotes";
import { DELIVERY, type Delivery } from "@/features/chat/hooks/useComposerSend";
import { KEY } from "@/lib/dom/keys";
import { stopRun } from "@/actions/stop-run";
import { useStore } from "@/stores";
import type { QueuedMessage } from "@/stores";

export interface ComposerKeyContext {
  history: { onKeyDown: (event: KeyboardEvent<HTMLElement>) => boolean };
  answer: { active: boolean; stop: () => void };
  pickerOpen: boolean;
  filteredCommands: readonly CommandEntry[];
  pickerNav: { index: number; onKeyDown: (event: KeyboardEvent<HTMLElement>) => void };
  applyPickerSelection: (entry: CommandEntry) => void;
  dismissPicker: () => void;
  replyTo: ReadonlyArray<ChatReplyContext> | null;
  setReplyTo: (replyTo: ReadonlyArray<ChatReplyContext> | null) => void;
  editingId: string | null;
  queueEdit: boolean;
  hasContent: boolean;
  cancelEdit: () => void;
  running: boolean;
  inputRef: RefObject<HTMLDivElement | null>;
  editQueuedMessage: (message: QueuedMessage) => void;
  submit: (delivery: Delivery) => void;
}

function plainEnter(event: KeyboardEvent<HTMLElement>) {
  return (
    event.key === KEY.enter && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey
  );
}

export function handleComposerKey(e: KeyboardEvent<HTMLElement>, ctx: ComposerKeyContext): void {
  if (ctx.history.onKeyDown(e)) return;
  const escaping = e.key === KEY.escape && !ctx.pickerOpen;
  if (escaping && ctx.answer.active) {
    e.preventDefault();
    ctx.answer.stop();
    return;
  }
  if (escaping && ctx.replyTo !== null) {
    e.preventDefault();
    ctx.setReplyTo(withoutQuote(ctx.replyTo, ctx.replyTo.length - 1));
    return;
  }
  if (escaping && ctx.editingId) {
    e.preventDefault();
    ctx.cancelEdit();
    return;
  }
  if (escaping && ctx.queueEdit) {
    e.preventDefault();
    if (ctx.hasContent) ctx.inputRef.current?.blur();
    else ctx.cancelEdit();
    return;
  }
  if (escaping && ctx.running) {
    e.preventDefault();
    void stopRun();
    return;
  }
  if (ctx.pickerOpen && ctx.filteredCommands.length > 0) {
    if (e.key === KEY.tab) {
      e.preventDefault();
      const selection = ctx.filteredCommands[ctx.pickerNav.index];
      if (selection) ctx.applyPickerSelection(selection);
      return;
    }
    if (e.key === KEY.escape) {
      e.preventDefault();
      ctx.dismissPicker();
      return;
    }
    if (e.key === KEY.arrowDown || e.key === KEY.arrowUp || plainEnter(e)) {
      ctx.pickerNav.onKeyDown(e);
      return;
    }
  }
  if (
    !ctx.pickerOpen &&
    e.key === KEY.arrowUp &&
    !e.shiftKey &&
    !e.altKey &&
    !e.metaKey &&
    !e.ctrlKey &&
    !ctx.answer.active &&
    ctx.replyTo === null &&
    ctx.inputRef.current &&
    serializeEditor(ctx.inputRef.current).trim() === ""
  ) {
    const previous = previousComposerEdit(useStore.getState());
    if (previous) {
      e.preventDefault();
      if (previous.kind === COMPOSER_EDIT_KIND.queued) ctx.editQueuedMessage(previous.message);
      else editMessage(previous.id);
      return;
    }
  }
  if (e.key === KEY.enter && !e.shiftKey) {
    e.preventDefault();
    ctx.submit((e.metaKey || e.ctrlKey) && ctx.running ? DELIVERY.steer : DELIVERY.queue);
  }
}
