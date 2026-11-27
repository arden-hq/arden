import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import "./chat-source-context.css";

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
