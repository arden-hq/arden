import { focusHolds } from "@/lib/dom/panelFocus";
import { retryEachFrame, type Cancel } from "@/lib/dom/schedule";
import { useRef, useState } from "react";
import { NotchReply } from "@/components/layout/NotchParts";
import { notchBridge } from "@/lib/desktop/bridge";
import { useOnMount } from "@/lib/react/useOnMount";
import { useLatest } from "@/lib/react/useLatest";

const FOCUS_FRAMES = 60;

/**
 * The notch's field. The window has no key focus until the owner presses into the field;
 * it takes the keys then and gives them back when the field loses them. A send clears the
 * field at once and never takes the keys away. One that fails puts the words back and
 * shakes the field.
 */
export function Composer({
  label,
  placeholder,
  disabled = false,
  onSend,
  onStop,
  onTyping
}: {
  /** The field's accessible name. */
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
  const typing = useRef<"no" | "taking" | "held">("no");
  const retry = useRef<Cancel | undefined>(undefined);

  const release = () => {
    retry.current?.();
    if (typing.current === "no") return;
    typing.current = "no";
    onTyping(false);
    void notchBridge().setTyping(false);
  };
  const take = async () => {
    if (typing.current !== "no") return;
    typing.current = "taking";
    onTyping(true);
    await notchBridge().setTyping(true);
    // The window becomes key before Chromium marks the page focused: retry until it holds.
    const attempt = () => {
      const field = input.current;
      if (field === null || typing.current !== "taking") return true;
      if (!focusHolds(field, (held) => held.focus())) return false;
      typing.current = "held";
      return true;
    };
    if (!attempt()) retry.current = retryEachFrame(attempt, FOCUS_FRAMES, release);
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
        if (typing.current === "held") release();
      }}
      onStop={onStop}
    />
  );
}
