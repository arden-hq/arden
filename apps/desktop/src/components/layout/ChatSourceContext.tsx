import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import "./chat-source-context.css";

const SOURCE_PLACEMENT = { transcript: "transcript", peek: "peek" } as const;
const SOURCE_KIND = { fork: "fork", excerpt: "excerpt" } as const;

type ForkSource = { kind: typeof SOURCE_KIND.fork; parentName: string };
type ExcerptSource = { kind: typeof SOURCE_KIND.excerpt; text: string };

type ChatSourceContextProps = { onJump: () => void } & (
  | {
      placement: typeof SOURCE_PLACEMENT.transcript;
      time: string;
      source: ForkSource;
    }
  | {
      placement: typeof SOURCE_PLACEMENT.peek;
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
  const transcript = placement === SOURCE_PLACEMENT.transcript;
  const forked = source.kind === SOURCE_KIND.fork;
  return (
    <div
      className="chat-source-context"
      data-source-placement={placement}
      role={transcript ? "note" : undefined}
    >
      {!transcript && time && <span className="chat-source-context__time">{time}</span>}
      {forked && <Badge tone="accent">Forked</Badge>}
      <span className="chat-source-context__text">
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
      <Button variant="bare" className="chat-source-context__jump" onClick={onJump}>
        {transcript ? "Open there" : "Show in chat"}
      </Button>
    </div>
  );
}
