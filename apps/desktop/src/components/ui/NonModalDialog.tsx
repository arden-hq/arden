import type { ComponentPropsWithRef } from "react";

export function NonModalDialog(
  props: Omit<ComponentPropsWithRef<"section">, "role" | "aria-modal">
): React.JSX.Element {
  return <section {...props} role="dialog" aria-modal={false} />;
}
