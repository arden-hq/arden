import type { ReactNode } from "react";
import { Dialog, type DialogProps, type DialogSize } from "@/components/ui/Dialog";

interface PageModalHeader {
  title: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
}

export interface PageModalProps extends Pick<
  DialogProps,
  | "open"
  | "onClose"
  | "children"
  | "fullHeight"
  | "disableEscape"
  | "required"
  | "elevated"
  | "dismissTransientsOnOpen"
  | "ariaLabel"
  | "role"
  | "origin"
> {
  size?: DialogSize;
  header?: PageModalHeader;
}

export function PageModal({ header, ...props }: PageModalProps) {
  return <Dialog scroll={false} header={header} {...props} />;
}
