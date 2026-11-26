import type { ReactNode } from "react";
import { ErrorBoundary } from "@/components/ui/ErrorBoundary";
import { Marker, MarkerContent } from "@/components/ui/Marker";

export function TurnBoundary({
  turnKey,
  children
}: {
  turnKey: string;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <ErrorBoundary
      label={`transcript turn ${turnKey}`}
      resetKey={turnKey}
      fallback={(_error, reset) => (
        <Marker as="button" type="button" className="py-1 hover:text-ink" onClick={reset}>
          <MarkerContent>This turn couldn’t render. Retry</MarkerContent>
        </Marker>
      )}
    >
      {children}
    </ErrorBoundary>
  );
}
