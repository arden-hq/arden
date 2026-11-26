import { createContext, use } from "react";
import { useIsStreaming } from "@openuidev/react-lang";

export interface AnswerBlockHost {
  readonly sessionId: string;
  readonly messageId: string;
  readonly streaming: boolean;
  readonly content: string | undefined;
  readonly beingFixed: boolean;
}

export const AnswerBlockHostContext = createContext<AnswerBlockHost | null>(null);

export function useControlsOff(): boolean {
  const host = use(AnswerBlockHostContext);
  return useIsStreaming() || host?.beingFixed === true;
}

export const AnswerBlockReadyContext = createContext(true);

export const AnswerBlockSnapContext = createContext(false);
