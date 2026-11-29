import type { ReactNode } from "react";
import { Dialog } from "@/components/ui/Dialog";

type SystemSheetTone = "success" | "warning" | "danger" | "neutral";

export interface SystemSheetProps {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  ariaLabel: string;
  children: ReactNode;
  footer?: ReactNode;
  status?: ReactNode;
  statusTone?: SystemSheetTone;
  headerAction?: ReactNode;
  closeLabel?: string;
  body?: "content" | "review";
  elevated?: boolean;
  fill?: boolean;
  compact?: boolean;
  dismissTransientsOnOpen?: boolean;
}

export function SystemSheet({
  open,
  onClose,
  title,
  ariaLabel,
  children,
  footer,
  status,
  statusTone = "neutral",
  headerAction,
  closeLabel = "Close",
  body = "content",
  elevated = false,
  fill = false,
  compact = false,
  dismissTransientsOnOpen = true
}: SystemSheetProps): React.JSX.Element {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      size={compact && !fill ? "md" : "xl"}
      fullHeight={fill}
      header={{ title, status, statusTone, actions: headerAction, closeLabel }}
      footer={footer}
      body={body}
      elevated={elevated}
      dismissTransientsOnOpen={dismissTransientsOnOpen}
      ariaLabel={ariaLabel}
    >
      {children}
    </Dialog>
  );
}
