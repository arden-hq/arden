import type { HTMLAttributes, ReactNode } from "react";
import { EndSlot } from "@/components/ui/EndSlot";
import { endMarks, type LineEnd } from "@/components/ui/lineEnd";

export function Line({
  as: Tag = "div",
  part,
  skin,
  lead,
  end,
  children,
  data,
  on
}: {
  as?: "div" | "header";
  part: string;
  skin?: string | undefined;
  lead?: ReactNode;
  end?: LineEnd | undefined;
  children: ReactNode;
  data?: Readonly<Record<`data-${string}`, string | undefined>>;
  on?: Pick<HTMLAttributes<HTMLElement>, "onKeyDown" | "onContextMenu"> | undefined;
}): React.JSX.Element {
  const hasLead = lead != null && lead !== false;
  return (
    <Tag
      {...data}
      {...on}
      {...endMarks(end)}
      className={skin === undefined ? `line ${part}` : `line ${part} ${skin}`}
      data-lead={hasLead ? "" : undefined}
    >
      {hasLead && <div className={`line__lead ${part}__lead`}>{lead}</div>}
      <div className={`line__main ${part}__main`}>{children}</div>
      {end !== undefined && <EndSlot end={end} part={part} />}
    </Tag>
  );
}
