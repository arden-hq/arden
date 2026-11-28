import "@/components/ui/ask.css";
import { chatRole } from "@/domain/chat/chatRole";
import { chatGroupAttributes } from "@/domain/chat/chatGroups";
import { ChatGroupSourceContext } from "@/domain/chat/chatGroupSourceContext";
import { useContext, type ReactElement, type ReactNode } from "react";
import { motion, useReducedMotionConfig } from "motion/react";
import { Badge } from "@/components/ui/Badge";
import { TEXT_BLOCK_ENTER, TEXT_SWAP_TRANSITION } from "@/lib/motion/tokens";

type DataAttributes = { readonly [key: `data-${string}`]: string | undefined };

export function SettledCard({
  actions,
  fresh,
  recordKeys,
  attributes,
  children
}: {
  actions?: ReactNode;
  fresh: boolean;
  recordKeys?: readonly string[];
  attributes?: DataAttributes;
  children: ReactNode;
}): React.JSX.Element {
  const reducedMotion = useReducedMotionConfig() ?? false;
  const source = useContext(ChatGroupSourceContext);
  return (
    <motion.div
      className="settled-card group/settled [--row-pad-inline:calc(var(--chat-line)-var(--border-width))] w-fit max-w-[var(--bubble-measure)] border border-line rounded-panel [border-start-start-radius:var(--chat-join-start,var(--r-panel))] [border-end-start-radius:var(--chat-join-end,var(--r-panel))] overflow-hidden bg-[var(--paper)]"
      {...chatRole("system")}
      {...(source === null ? {} : chatGroupAttributes(source))}
      {...attributes}
      data-continuity-record={
        recordKeys === undefined || recordKeys.length === 0 ? undefined : recordKeys.join(" ")
      }
      initial={fresh && !reducedMotion ? TEXT_BLOCK_ENTER : false}
      animate={{ opacity: 1, filter: "blur(0px)", transitionEnd: { filter: "none" } }}
      transition={TEXT_SWAP_TRANSITION}
    >
      {children}
      {actions && (
        <div className="settled-card__actions pt-3 px-[calc(var(--chat-line)-var(--border-width))] pb-3.5 empty:hidden">
          {actions}
        </div>
      )}
    </motion.div>
  );
}

export function SettledCardSection({
  children,
  id
}: {
  children: ReactNode;
  id?: string;
}): React.JSX.Element {
  return (
    <div
      className="pt-3 px-[calc(var(--chat-line)-var(--border-width))] pb-3.5 group-[:not(:has(.choice-pills,.settled-card\_\_actions:not(:empty)))]/settled:py-[calc(var(--space-2)-var(--border-width))]"
      data-id={id}
    >
      {children}
    </div>
  );
}

export interface ChoicePill {
  readonly label: string;
  readonly chosen: boolean;
}

export function ChoicePills({ pills }: { pills: readonly ChoicePill[] }): React.JSX.Element | null {
  if (pills.length === 0) return null;
  return (
    <SettledCardPart kind="answer">
      <ul className="choice-pills flex flex-wrap gap-1.5 my-0 p-0 list-none">
        {pills.map((pill, index) => (
          <li key={index}>
            <Badge size="lg" variant={pill.chosen ? "filled" : "outline"} strong={pill.chosen} wrap>
              {pill.chosen && <span className="sr-only">Chosen: </span>}
              {pill.label}
            </Badge>
          </li>
        ))}
      </ul>
    </SettledCardPart>
  );
}

export function SettledCardPart({
  kind,
  children
}: {
  kind: "task" | "question" | "answer" | "note" | "proposal-note";
  children: ReactNode;
}): ReactElement {
  let pad = "pt-2 first:pt-0 [[data-settled-part=task]+&]:pt-1";
  if (kind === "proposal-note") pad = "pt-1 first:pt-0";
  else if (kind === "note") pad = "pt-1.5";
  else if (kind === "question")
    pad = "pt-2 first:pt-0 [[data-settled-part=task]+&]:pt-1 [[data-settled-part=note]+&]:pt-0";
  return (
    <div className={`min-w-0 ${pad}`} data-settled-part={kind}>
      {children}
    </div>
  );
}
