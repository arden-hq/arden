import { useState, type KeyboardEvent, type ReactNode } from "react";
import { PromptHistoryPicker } from "@/features/chat/components/CommandPicker";
import { readStored, writeStored } from "@/lib/data/storage";

const STORAGE_KEY = "arden.desktop.promptHistory.v1";
const MENTION_OR_REFERENCE = /(^|\s)[/@]|[{[]/;

const loadPromptHistory = (): string[] =>
  readStored(STORAGE_KEY, (v) =>
    Array.isArray(v) ? v.filter((item) => typeof item === "string") : undefined
  ) ?? [];

function rememberPrompt(history: ReadonlyArray<string>, sent: string): string[] {
  const text = sent.trim();
  if (text.length < 12 || text.length > 240 || text.includes("\n")) return [...history];
  const key = text.toLowerCase();
  const next = [text, ...history.filter((item) => item.toLowerCase() !== key)].slice(0, 50);
  writeStored(STORAGE_KEY, next);
  return next;
}

function promptCompletion(draft: string, history: ReadonlyArray<string>): string | undefined {
  if (
    draft.trim().length < 2 ||
    /^\s/.test(draft) ||
    draft.includes("\n") ||
    MENTION_OR_REFERENCE.test(draft)
  )
    return undefined;
  const typed = draft.toLowerCase();
  return history
    .find((item) => item.length > draft.length && item.toLowerCase().startsWith(typed))
    ?.slice(draft.length);
}

export function usePromptHistory({
  draft,
  caret,
  blocked,
  setDraft
}: {
  draft: string;
  caret: number;
  blocked: boolean;
  setDraft: (text: string) => void;
}): {
  readonly onKeyDown: (event: KeyboardEvent<HTMLElement>) => boolean;
  readonly remember: (sent: string) => void;
  readonly picker: ReactNode;
  readonly completion: string | undefined;
} {
  const [history, setHistory] = useState(loadPromptHistory);
  const [recentOpen, setRecentOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const recent = history.slice(0, 5);
  const listed = recentOpen && !blocked && draft.length === 0 && recent.length > 0;
  const rest =
    blocked || listed || caret !== draft.length ? undefined : promptCompletion(draft, history);
  const fill = (text: string) => {
    setRecentOpen(false);
    setDraft(text);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>): boolean => {
    if (event.altKey || event.shiftKey) return false;
    if (event.metaKey || event.ctrlKey) {
      const word = rest === undefined ? null : /^\s*\S+/.exec(rest);
      if (event.key !== "ArrowRight" || word === null) return false;
      event.preventDefault();
      fill(draft + word[0]);
      return true;
    }
    if (listed) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        setIndex((index + (event.key === "ArrowDown" ? 1 : -1) + recent.length) % recent.length);
        return true;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        if (recent[index] !== undefined) fill(recent[index]);
        return true;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setRecentOpen(false);
        return true;
      }
      return false;
    }
    if (rest !== undefined && (event.key === "Tab" || event.key === "ArrowRight")) {
      event.preventDefault();
      fill(draft + rest);
      return true;
    }
    if (event.key === "ArrowDown" && !blocked && draft.length === 0 && recent.length > 0) {
      event.preventDefault();
      setIndex(0);
      setRecentOpen(true);
      return true;
    }
    return false;
  };
  return {
    onKeyDown,
    completion: rest,
    remember: (sent) => setHistory(rememberPrompt(history, sent)),
    picker: listed ? (
      <PromptHistoryPicker prompts={recent} index={index} setIndex={setIndex} onSelect={fill} />
    ) : null
  };
}
