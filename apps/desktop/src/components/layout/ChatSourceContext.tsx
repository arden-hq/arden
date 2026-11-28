import clsx from "clsx";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";

type ForkSource = { kind: "fork"; parentName: string };
type ExcerptSource = { kind: "excerpt"; text: string };

type ChatSourceContextProps = { onJump: () => void } & (
  | {
      placement: "transcript";
      time: string;
      source: ForkSource;
    }
  | {
      placement: "peek";
      time: string | null;
      source: ForkSource | ExcerptSource;
    }
);

export function ChatSourceContext({
  placement,
  time,
  source,
  onJump
}: ChatSourceContextProps): React.JSX.Element {
  const transcript = placement === "transcript";
  const forked = source.kind === "fork";
  return (
    <div
      className={clsx(
        "flex items-baseline gap-x-2",
        transcript
          ? "gap-y-2 py-2 text-muted text-metadata"
          : "shrink-0 flex-wrap gap-y-0.5 pt-2.5 px-4 pb-0 after:content-[''] after:basis-full after:h-px after:mt-2 after:bg-line after:pointer-events-none"
      )}
      data-source-placement={placement}
      role={transcript ? "note" : undefined}
    >
      {!transcript && time && (
        <span className="flex-none text-muted text-metadata tabular-nums">{time}</span>
      )}
      {forked && <Badge tone="accent">Forked</Badge>}
      <span
        className={clsx(
          "[&_em]:text-ink-soft [&_em]:not-italic [&_em]:font-medium",
          !transcript &&
            "flex-1 min-w-0 text-muted text-metadata leading-[var(--leading-reading)] truncate"
        )}
      >
        {forked ? (
          <>
            {transcript ? "Continues " : "from "}
            <em>{source.parentName}</em>
            {transcript && <> from {time}</>}
          </>
        ) : (
          source.text
        )}
      </span>
      <Button variant="bare" onClick={onJump}>
        <span className="text-accent-strong text-metadata font-medium hover:underline">
          {transcript ? "Open there" : "Show in chat"}
        </span>
      </Button>
    </div>
  );
}
