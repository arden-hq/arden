import "@/components/ui/ask.css";
import { chatRole } from "@/domain/chat/chatRole";
import { chatGroupAttributes } from "@/domain/chat/chatGroups";
import { ChatGroupSourceContext } from "@/domain/chat/chatGroupSourceContext";
import clsx from "clsx";
import { useContext, type ReactElement, type ReactNode } from "react";
import { motion, useReducedMotionConfig } from "motion/react";
import { Check } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";
import { TEXT_BLOCK_ENTER, TEXT_SWAP_TRANSITION } from "@/lib/motion/tokens";

type DataAttributes = { readonly [key: `data-${string}`]: string | undefined };

const MEASURE = "w-full max-w-[var(--bubble-measure)]";

export function SettledCard({
  tray,
  fresh,
  recordKeys,
  attributes,
  children
}: {
  tray?: ReactNode;
  fresh: boolean;
  recordKeys?: readonly string[];
  attributes?: DataAttributes;
  children: ReactNode;
}): React.JSX.Element {
  const reducedMotion = useReducedMotionConfig() ?? false;
  const source = useContext(ChatGroupSourceContext);
  const card = (
    <motion.div
      className={clsx("settled-card overflow-hidden", tray === undefined ? MEASURE : "w-full")}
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
    </motion.div>
  );
  if (tray === undefined) return card;
  return (
    <div className={`relative ${MEASURE}`} data-reveal-scope>
      {tray}
      {card}
    </div>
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
      className="pt-3 pb-3 px-[var(--chat-line)] has-[[data-settled-part=chosen],[data-settled-part=answer]]:pb-3.5"
      data-id={id}
    >
      {children}
    </div>
  );
}

type SettledPartKind = "task" | "question" | "chosen" | "answer" | "note";

const PART_PAD: Record<SettledPartKind, string> = {
  task: "",
  question: "[[data-settled-part=task]+&]:pt-0.5 [[data-settled-part=note]+&]:pt-0",
  chosen: "pt-2.5",
  answer: "pt-1.5 [[data-settled-part=chosen]+&]:pt-2",
  note: "pt-1.5"
};

export function SettledCardPart({
  kind,
  children
}: {
  kind: SettledPartKind;
  children: ReactNode;
}): ReactElement {
  return (
    <div className={clsx("min-w-0", PART_PAD[kind])} data-settled-part={kind}>
      {children}
    </div>
  );
}

export function SettledCardLine({
  status,
  children
}: {
  status?: ReactNode;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <div className="flex items-baseline gap-4">
      <div className="min-w-0 flex-1">{children}</div>
      {status}
    </div>
  );
}

export function SettledStatus({
  done,
  children
}: {
  done: boolean;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <span
      className={clsx(
        "inline-flex flex-none items-center gap-1.5 type-label tabular-nums whitespace-nowrap",
        done ? "text-ink-soft" : "text-whisper"
      )}
    >
      {done && <Check size={ICON.XS} aria-hidden />}
      {children}
    </span>
  );
}

export function SettledChoices({ labels }: { labels: readonly string[] }): React.JSX.Element {
  return (
    <ul className="flex flex-wrap gap-1.5 my-0 p-0 list-none">
      {labels.map((label, index) => (
        <li
          key={index}
          className="inline-flex items-center gap-1.5 py-1.5 ps-2.5 pe-3 rounded-row bg-[var(--user-bubble-bg)] shadow-[var(--shadow-user-bubble)] text-ink type-body [overflow-wrap:anywhere]"
        >
          <Check size={ICON.SM} className="flex-none text-[color:var(--accent-ink)]" aria-hidden />
          {label}
        </li>
      ))}
    </ul>
  );
}
