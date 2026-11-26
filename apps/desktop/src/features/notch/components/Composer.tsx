import { focusHolds } from "@/lib/dom/panelFocus";
import { retryEachFrame, type Cancel } from "@/lib/dom/schedule";
import { useRef, useState } from "react";
import { NotchReply } from "@/components/layout/NotchParts";
import { notchBridge } from "@/lib/desktop/bridge";
import { useOnMount } from "@/lib/react/useOnMount";
import { useLatest } from "@/lib/react/useLatest";

const COMPOSER_TYPING = { held: "held", no: "no", taking: "taking" } as const;
type ComposerTyping = (typeof COMPOSER_TYPING)[keyof typeof COMPOSER_TYPING];

const FOCUS_FRAMES = 60;

export function Composer({
  label,
  placeholder,
  disabled = false,
  onSend,
  onStop,
  onTyping
}: {
  readonly label: string;
  readonly placeholder: string;
  readonly disabled?: boolean;
  readonly onSend: (text: string) => Promise<void>;
  readonly onStop?: (() => void) | undefined;
  readonly onTyping: (on: boolean) => void;
}): React.JSX.Element {
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const [failed, setFailed] = useState(false);
  const typing = useRef<ComposerTyping>(COMPOSER_TYPING.no);
  const retry = useRef<Cancel | undefined>(undefined);

  const release = () => {
    retry.current?.();
    if (typing.current === COMPOSER_TYPING.no) return;
    typing.current = COMPOSER_TYPING.no;
    onTyping(false);
    void notchBridge().setTyping(false);
  };
  const take = async () => {
    if (typing.current !== COMPOSER_TYPING.no) return;
    typing.current = COMPOSER_TYPING.taking;
    onTyping(true);
    await notchBridge().setTyping(true);
    const focusOnceChromiumCatchesUp = () => {
      const field = input.current;
      if (field === null || typing.current !== COMPOSER_TYPING.taking) return true;
      if (!focusHolds(field, (held) => held.focus())) return false;
      typing.current = COMPOSER_TYPING.held;
      return true;
    };
    if (!focusOnceChromiumCatchesUp())
      retry.current = retryEachFrame(focusOnceChromiumCatchesUp, FOCUS_FRAMES, release);
  };
  const leave = useLatest(release);
  useOnMount(() => () => leave.current());

  return (
    <NotchReply
      ref={input}
      label={label}
      placeholder={placeholder}
      value={text}
      disabled={disabled}
      failed={failed ? "Couldn’t send. Press Return to try again." : undefined}
      onChange={(event) => {
        setText(event.target.value);
        setFailed(false);
      }}
      onSend={() => {
        const message = text.trim();
        if (message === "") return;
        setText("");
        setFailed(false);
        onSend(message).catch(() => {
          setFailed(true);
          setText((now) => (now === "" ? message : now));
        });
      }}
      onPointerDown={() => void take()}
      onBlur={() => {
        if (typing.current === COMPOSER_TYPING.held) release();
      }}
      onStop={onStop}
    />
  );
}
