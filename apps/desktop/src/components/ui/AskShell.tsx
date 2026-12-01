import type { ReactElement, ReactNode } from "react";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { CardContent, CardHead } from "@/components/ui/CardParts";
import { InlineMarkup } from "@/components/ui/InlineMarkup";
import { inlineLabel } from "@/lib/markdown/inlineMarkup";
import "@/components/ui/ask.css";

export interface AskHead {
  readonly source: ReactNode;
  readonly when: ReactNode;
  readonly trail?: ReactNode;
}

export function AskShell({
  state,
  reading,
  head,
  heading,
  children,
  footer,
  status,
  questionId,
  record
}: {
  state: "open" | "resolved";
  reading: string;
  head: AskHead | null;
  heading: string;
  children?: ReactNode;
  footer?: ReactNode;
  status: ReactNode;
  questionId: string;
  record?: string | undefined;
}): React.JSX.Element {
  return (
    <section
      className="ask-block [--column-room:var(--space-4)] min-w-0 text-[length:var(--text-body)] data-[state=open]:bg-[var(--card)] [.ask-stack>&]:[--column-room:calc(var(--chat-line)-var(--border-width))] [.layout-card>&]:[--column-room:0px] [.layout-card>&]:data-[state=open]:bg-transparent [.layout-card>&_[data-card-actions]_[data-push]]:ms-0"
      data-state={state}
      data-question-id={questionId}
      data-continuity-record={record}
    >
      <BlurSwap
        variant="block"
        swapKey={reading}
        className="ask-block__layout [&>[data-card-actions]]:pt-3 has-[>.ask-block\_\_body>[data-ask-part=choices]]:[&>[data-card-actions]]:pt-2"
        column
      >
        <CardHead
          source={head?.source}
          when={head?.when}
          trail={head?.trail}
          title={
            <h2
              className={`my-0 max-w-[60ch] text-ink [text-wrap:pretty] ${
                state === "open" ? "type-body font-medium" : "line-clamp-2 type-chat-title"
              }`}
              title={inlineLabel(heading)}
            >
              <InlineMarkup text={heading} />
            </h2>
          }
        />
        <CardContent kind="ask" actions={footer}>
          {children}
          {status && <AskPart kind="status">{status}</AskPart>}
        </CardContent>
      </BlurSwap>
    </section>
  );
}

export function AskStack({ children }: { children: ReactNode }): React.JSX.Element {
  return (
    <div className="ask-stack border border-line rounded-panel overflow-hidden bg-[var(--paper)] has-[>.ask-block[data-state=open]]:border-line-strong [&>.ask-block]:pt-3 [&>.ask-block]:pb-3.5 [&>.ask-block+.ask-block]:border-t [&>.ask-block+.ask-block]:border-line [&>[data-new-line]]:my-0 [&>[data-new-line]]:pt-2 [&>[data-new-line]]:px-4 [&>[data-new-line]]:pb-0 [&>[data-new-line]+.ask-block]:border-t-0">
      {children}
    </div>
  );
}

export function AskPart({
  kind,
  children
}: {
  kind: "detail" | "answer" | "timer" | "choices" | "status";
  children: ReactNode;
}): ReactElement {
  let pad = "pt-1.5";
  if (kind === "timer") pad = "pt-3";
  else if (kind === "choices" || kind === "status") pad = "pt-2";
  return (
    <div
      className={`[--column-room:var(--space-2)] ${pad} ${kind === "status" ? "[&>*]:my-0" : ""}`}
      data-ask-part={kind}
      data-column=""
    >
      {children}
    </div>
  );
}
