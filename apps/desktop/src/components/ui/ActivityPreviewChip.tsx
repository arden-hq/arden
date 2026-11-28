import type { ReactNode } from "react";
import { Tooltip } from "@/components/ui/Tooltip";

export function ActivityPreviewChip({
  mark,
  name,
  doing,
  title,
  actions
}: {
  mark: ReactNode;
  name: string;
  doing: string | undefined;
  title?: string | undefined;
  actions: ReadonlyArray<{
    label: string;
    title?: string;
    disabled?: boolean;
    onClick: () => void;
  }>;
}): React.JSX.Element {
  return (
    <div className="absolute z-2 right-0 bottom-0 left-0 flex items-end gap-1 pt-0 px-2 pb-2 pointer-events-none [&>*]:pointer-events-auto">
      <span
        className="browser-preview__glass flex min-w-0 max-w-full items-stretch overflow-hidden rounded-control text-[color-mix(in_oklab,var(--media-foreground)_72%,transparent)] type-[var(--weight-medium)_var(--text-metadata)/1_var(--sans)] whitespace-nowrap"
        title={title}
      >
        <span className="flex min-w-0 items-center gap-1 py-1.5 px-2">
          {mark}
          <b className="min-w-0 truncate text-[color:var(--media-foreground)] font-medium">
            {name}
          </b>
          {doing !== undefined && <span className="min-w-0 truncate">{doing}</span>}
        </span>
      </span>
      {actions.map((action) => {
        const button = (
          <button
            type="button"
            className="flex flex-none items-center py-1.5 px-2 text-[color-mix(in_oklab,var(--media-foreground)_82%,transparent)] type-[inherit] transition-colors duration-fast ease-out hover:text-[color:var(--media-foreground)] focus-visible:outline-none focus-visible:shadow-[0_0_0_2px_var(--media-background),0_0_0_4px_var(--focus-color)]"
            disabled={action.disabled}
            onClick={action.onClick}
          >
            {action.label}
          </button>
        );
        return (
          <span
            key={action.label}
            className="browser-preview__glass flex flex-none min-w-0 max-w-full items-stretch rounded-control text-[color-mix(in_oklab,var(--media-foreground)_72%,transparent)] type-[var(--weight-medium)_var(--text-metadata)/1_var(--sans)] whitespace-nowrap"
          >
            {action.title === undefined ? button : <Tooltip label={action.title}>{button}</Tooltip>}
          </span>
        );
      })}
    </div>
  );
}
