import type { ReactElement, ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { nestedOpener } from "@/components/ui/nestedOpener";
import { ChevronRight } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";

export interface Link {
  readonly key: string;
  readonly icon: ReactElement;
  readonly label: string;
  readonly meta?: ReactNode;
  readonly disabled?: boolean;
  readonly title?: string | undefined;
  readonly onOpen: () => void;
  readonly nestedViewId?: string;
}

export function Links({ links }: { links: readonly Link[] }): React.JSX.Element | null {
  if (links.length === 0) return null;
  return (
    <ul
      className="layout-links [--hang-start:var(--card-inset)] [--hang-end:var(--card-inset)] flex flex-wrap gap-2 p-0 list-none [&>li]:min-w-0 [&>li]:max-w-full [&>li>.arden-button]:max-w-full"
      data-hangs=""
    >
      {links.map((link) => (
        <li key={link.key}>
          <Button
            variant="quiet"
            size="sm"
            animateLabelWidth={false}
            {...(link.nestedViewId === undefined ? {} : nestedOpener(link.nestedViewId))}
            leadingIcon={link.icon}
            trailingIcon={<ChevronRight size={ICON.SM} aria-hidden />}
            title={link.title}
            disabled={link.disabled && link.title === undefined}
            disabledReason={link.disabled ? link.title : undefined}
            onClick={link.onOpen}
          >
            <span className="min-w-0 overflow-hidden text-ellipsis">{link.label}</span>
            {link.meta != null && (
              <span className="flex-none text-muted [font:var(--type-meta)] tabular-nums">
                {link.meta}
              </span>
            )}
          </Button>
        </li>
      ))}
    </ul>
  );
}
