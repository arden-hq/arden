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

/** False only in a block's first render, which is never painted: react-lang
 *  fills its store in an effect, so that render has no values yet. Parts draw
 *  nothing until it turns true, then draw once with the values in place, so
 *  nothing computes from an empty store and nothing animates on mount. */
export const AnswerBlockReadyContext = createContext(true);

export const AnswerBlockSnapContext = createContext(false);
