import { useCallback } from "react";
import { useTimeoutFlag } from "@/hooks/useTimeoutFlag";
import { copyText } from "@/lib/desktop/clipboard";
import { MOTION } from "@/lib/motion/tokens";

export type CopySource = string | (() => string | Promise<string>);

/** The copy action and its confirmation. "Copied" shows only when the text
 *  actually landed: copyText reports a real success, where the bare
 *  clipboard call resolves without writing in this webview. */
export function useCopy(): readonly [boolean, (source: CopySource) => Promise<boolean>] {
  const [copied, flashCopied] = useTimeoutFlag(MOTION.copyFeedback * 1000);
  const copy = useCallback(
    async (source: CopySource) => {
      const text = typeof source === "string" ? source : await source();
      const written = await copyText(text);
      if (written) flashCopied();
      return written;
    },
    [flashCopied]
  );
  return [copied, copy] as const;
}
