import { useState, type KeyboardEvent, type ReactNode } from "react";
import { PromptHistoryPicker } from "@/features/chat/components/PromptHistoryPicker";
import {
  RECENT_PROMPTS,
  loadPromptHistory,
  promptCompletion,
  rememberPrompt
} from "@/features/chat/lib/promptHistory";
import { KEY } from "@/lib/dom/keys";

interface PromptHistory {
  readonly onKeyDown: (event: KeyboardEvent<HTMLElement>) => boolean;
  readonly remember: (sent: string) => void;
  readonly picker: ReactNode;
  readonly completion: string | undefined;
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
}): PromptHistory {
  const [history, setHistory] = useState(loadPromptHistory);
  const [recentOpen, setRecentOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const recent = history.slice(0, RECENT_PROMPTS);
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
      if (event.key !== KEY.arrowRight || word === null) return false;
      event.preventDefault();
      fill(draft + word[0]);
      return true;
    }
    if (listed) {
      if (event.key === KEY.arrowDown || event.key === KEY.arrowUp) {
        event.preventDefault();
        const step = event.key === KEY.arrowDown ? 1 : -1;
        setIndex((index + step + recent.length) % recent.length);
        return true;
      }
      if (event.key === KEY.enter || event.key === KEY.tab) {
        event.preventDefault();
        const picked = recent[index];
        if (picked !== undefined) fill(picked);
        return true;
      }
      if (event.key === KEY.escape) {
        event.preventDefault();
        setRecentOpen(false);
        return true;
      }
      return false;
    }
    if (rest !== undefined && (event.key === KEY.tab || event.key === KEY.arrowRight)) {
      event.preventDefault();
      fill(draft + rest);
      return true;
    }
    if (event.key === KEY.arrowDown && !blocked && draft.length === 0 && recent.length > 0) {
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
