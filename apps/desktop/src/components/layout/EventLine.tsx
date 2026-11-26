import type { ReactElement, ReactNode } from "react";
import { PressTarget } from "@/components/ui/PressTarget";
import "./event-line.css";

const EVENT_TONE = { danger: "danger" } as const;
type EventTone = (typeof EVENT_TONE)[keyof typeof EVENT_TONE];

export function EventLine({
  lead,
  name,
  verb,
  detail,
  tone,
  title,
  expanded,
  messageId,
  onPress
}: {
  lead: ReactNode;
  name: string;
  verb: string;
  detail: string | null;
  tone?: EventTone | undefined;
  title: string;
  expanded: boolean;
  messageId: string;
  onPress: () => void;
}): ReactElement {
  return (
    <PressTarget
      onPress={onPress}
      data-id={messageId}
      data-tone={tone}
      className="event-line"
      aria-haspopup="dialog"
      aria-expanded={expanded}
      title={title}
    >
      <span className="event-line__text">
        <span className="event-line__lead">{lead}</span>
        <b className="event-line__name">{name}</b>{" "}
        <span className="event-line__verb">{detail === null ? verb : `${verb}:`}</span>
        {detail !== null && <span className="event-line__detail">{detail}</span>}
      </span>
    </PressTarget>
  );
}
