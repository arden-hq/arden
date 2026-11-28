import { Component, useRef, type ErrorInfo, type ReactNode } from "react";
import { useScrollFade } from "@/components/ui/scrollFade";
import { RecoveryPanel } from "@/components/layout/StatusLayout";
import { Button } from "@/components/ui/Button";
import { openProblemReport } from "@/lib/desktop/serviceScreen";

interface Props {
  children: ReactNode;
  label?: string;
  resetKey?: unknown;
  fallback?: (error: Error, reset: () => void, report: () => void) => ReactNode;
}

interface State {
  error: Error | null;
  componentStack: string;
}

export class ErrorBoundary extends Component<Props, State> {
  override state: State = { error: null, componentStack: "" };

  static getDerivedStateFromError(error: Error): State {
    return { error, componentStack: "" };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    this.setState({ componentStack: info.componentStack ?? "" });
    console.error(
      `[arden] render error caught by ErrorBoundary${this.props.label ? ` (${this.props.label})` : ""}`,
      error,
      info
    );
  }

  override componentDidUpdate(previous: Props): void {
    if (this.state.error && previous.resetKey !== this.props.resetKey) this.reset();
  }

  reset = (): void => {
    this.setState({ error: null, componentStack: "" });
  };

  report = (): void => {
    const { error, componentStack } = this.state;
    if (!error) return;
    const where = this.props.label ?? "view";
    const stack = componentStack.trim().split("\n").slice(0, 12).join("\n");
    openProblemReport({
      reason: "render_error",
      detail: `${where}: ${error.message}${stack === "" ? "" : `\n${stack}`}`
    });
  };

  override render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    if (this.props.fallback) return this.props.fallback(error, this.reset, this.report);
    return <DefaultFallback error={error} onReset={this.reset} onReport={this.report} />;
  }
}

function DefaultFallback({
  error,
  onReset,
  onReport
}: {
  error: Error;
  onReset: () => void;
  onReport: () => void;
}) {
  const detail = useRef<HTMLPreElement>(null);
  useScrollFade(detail, true);
  return (
    <RecoveryPanel
      title={
        <div className="text-fixed-subsection leading-[calc(1.75/1.125)] font-semibold tracking-[var(--tracking-heading)] text-ink">
          Couldn’t display this view.
        </div>
      }
      description={
        <div className="text-fixed-label leading-[calc(1.25/0.875)] text-muted">
          Retry. If it keeps failing, reload the window.
        </div>
      }
      detail={
        <pre
          ref={detail}
          className="scroll-thin text-fixed-metadata leading-[calc(1/0.75)] text-muted font-mono whitespace-pre-wrap break-words max-h-32 overflow-auto"
        >
          {error.message}
        </pre>
      }
      actions={
        <>
          <Button variant="primary" size="sm" onClick={onReset}>
            Retry
          </Button>
          <Button variant="ghost" size="sm" onClick={() => window.location.reload()}>
            Reload window
          </Button>
          <Button variant="ghost" size="sm" onClick={onReport}>
            Report problem
          </Button>
        </>
      }
    />
  );
}
