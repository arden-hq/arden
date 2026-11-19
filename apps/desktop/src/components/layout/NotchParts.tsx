import {
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEventHandler,
  type FocusEventHandler,
  type PointerEventHandler,
  type ReactElement,
  type ReactNode,
  type Ref
} from "react";
import { ArrowUp, ChevronLeft, Stop, X } from "@/components/icons";
import { TICK_PATH } from "@/components/tick";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { Input } from "@/components/ui/Input";
import { StatusMark } from "@/components/ui/StatusMark";
import { withCssVars } from "@/lib/dom/cssVars";
import { reduceMotion } from "@/lib/motion/reduceMotion";
import { ICON } from "@/lib/theme/icons";
import { NOTCH_TILE } from "./NotchShape";

/** The sizes a place's small mark is drawn at: beside the camera's row of tabs, and in a list row. */
const HOME_SIZE = { tab: 18, row: 28 } as const;
/** How near the end a conversation must be scrolled to follow a new message. */
const NEAR_END = 32;

/**
 * A place's mark at tile size: a box the mark fills. A Space's own mark is drawn larger
 * than the box and clipped by whatever holds it, so the tile is a rounded square of it and
 * a small mark a round one. `soft` is the face of a chat on no Space: a quiet fill behind
 * the house mark.
 */
export function NotchFace({
  soft = false,
  children
}: {
  readonly soft?: boolean;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <span className="notch-face" data-soft={soft ? "" : undefined}>
      {children}
    </span>
  );
}

/**
 * A place's small mark: the same face as its tile, scaled down. It is the tile's home: the
 * tile grows out of it and shrinks back onto it (`NotchShapeHandle.move` finds it by `place`).
 */
export function NotchHome({
  place,
  size,
  children
}: {
  readonly place: string;
  readonly size: keyof typeof HOME_SIZE;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <span
      className="notch-home"
      data-notch-home={place}
      data-size={size}
      style={withCssVars({
        "--notch-home-size": `${HOME_SIZE[size]}px`,
        "--notch-home-scale": HOME_SIZE[size] / NOTCH_TILE
      })}
    >
      {children}
    </span>
  );
}

/** One working place at the open card's top left. A press makes it the card. */
export function NotchTab({
  name,
  current,
  onPick,
  children
}: {
  readonly name: string;
  readonly current: boolean;
  readonly onPick: () => void;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <button
      type="button"
      className="notch-tab"
      aria-label={name}
      aria-current={current}
      onClick={onPick}
    >
      {children}
    </button>
  );
}

/** The arrow at the open card's top left that returns to the list. */
export function NotchBack({
  label,
  onBack
}: {
  readonly label: string;
  readonly onBack: () => void;
}): ReactElement {
  return (
    <button type="button" className="notch-tab notch-tab--back" aria-label={label} onClick={onBack}>
      <ChevronLeft size={ICON.MD} />
    </button>
  );
}

/**
 * The signal on the right of the camera: an amber dot while Arden waits on the owner, a
 * green check that draws itself when work ends, a red exclamation mark when it fails. It
 * never says so in words; `label` is its accessible name.
 */
export function NotchSignal({
  kind,
  label
}: {
  readonly kind: "asks" | "done" | "failed";
  readonly label: string;
}): ReactElement {
  if (kind === "asks") return <StatusMark kind="dot" tone="warn" label={label} />;
  return (
    <svg className="notch-glyph" data-kind={kind} viewBox="0 0 24 24" role="img" aria-label={label}>
      {kind === "done" ? <path d={TICK_PATH} pathLength={1} /> : <path d="M12 5v8.5M12 18.6v.4" />}
    </svg>
  );
}

/**
 * The card's first block, beside the tile: the place's name, then one line in the place's
 * colour saying what Arden is doing with a thin bar moving under it, or the question Arden
 * asks. `small` is the chat's, beside the small tile.
 */
export function NotchInfo({
  name,
  line,
  bar = false,
  question
}: {
  readonly name: string;
  readonly line?: string | undefined;
  readonly bar?: boolean;
  readonly question?: string | undefined;
}): ReactElement {
  return (
    <div className="notch-info">
      <div className="notch-info__name">{name}</div>
      {question !== undefined && <div className="notch-info__question">{question}</div>}
      {line !== undefined && <div className="notch-info__line">{line}</div>}
      {bar && (
        <div className="notch-bar" aria-hidden>
          <i />
        </div>
      )}
    </div>
  );
}

/** Words on the card: Arden's last line, held to three lines, or a quieter detail. */
export function NotchSaid({
  quiet = false,
  children
}: {
  readonly quiet?: boolean;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <p className="notch-said" data-quiet={quiet ? "" : undefined}>
      {children}
    </p>
  );
}

/** What an approval would do, whole: it scrolls inside its own capped box. */
export function NotchPayload({
  mono = false,
  children
}: {
  readonly mono?: boolean;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <EdgeScroll className="notch-payload" data-mono={mono ? "" : undefined}>
      {children}
    </EdgeScroll>
  );
}

export interface NotchLine {
  readonly key: string;
  /** `me` is the owner's, a bubble on the right; `arden` is a reply; `note` is what arrived from elsewhere. */
  readonly kind: "me" | "arden" | "note";
  readonly text: string;
}

/**
 * The whole conversation, scrollable, starting at the latest message. A line that arrives
 * later is the only thing that moves: it rises in, and the scroller follows it when the
 * owner sent it or was already at the end.
 */
export function NotchTalk({ lines }: { readonly lines: readonly NotchLine[] }): ReactElement {
  const scroller = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const mounted = useRef(false);
  const [first] = useState(() => new Set(lines.map((line) => line.key)));
  const last = lines.at(-1);
  const lastKey = last?.key;
  const mine = last?.kind === "me";
  useLayoutEffect(() => {
    const box = scroller.current;
    if (box === null) return;
    if (!mounted.current) {
      mounted.current = true;
      box.scrollTop = box.scrollHeight;
      return;
    }
    if (lastKey === undefined || !(mine || atEnd.current)) return;
    box.scrollTo({ top: box.scrollHeight, behavior: reduceMotion() ? "auto" : "smooth" });
    atEnd.current = true;
  }, [lastKey, mine]);
  return (
    <EdgeScroll
      ref={scroller}
      className="notch-talk"
      onScroll={(event) => {
        const box = event.currentTarget;
        atEnd.current = box.scrollHeight - box.scrollTop - box.clientHeight < NEAR_END;
      }}
    >
      {lines.map((line) => (
        <p key={line.key} data-kind={line.kind} data-fresh={first.has(line.key) ? undefined : ""}>
          {line.text}
        </p>
      ))}
    </EdgeScroll>
  );
}

/**
 * The composer: one field, always there, with the small stop button inside it while Arden
 * works. The field is the house's bare one (`Input appearance="contained"`); this holder
 * paints its pill. A send that failed shows as one shake and the field's own tint, never as a line of
 * text; `failed` holds the words for a screen reader.
 */
export function NotchReply({
  ref,
  label,
  placeholder,
  value,
  disabled = false,
  failed,
  onChange,
  onSend,
  onPointerDown,
  onBlur,
  onStop
}: {
  readonly ref: Ref<HTMLInputElement>;
  readonly label: string;
  readonly placeholder: string;
  readonly value: string;
  readonly disabled?: boolean;
  readonly failed?: string | undefined;
  readonly onChange: ChangeEventHandler<HTMLInputElement>;
  readonly onSend: () => void;
  readonly onPointerDown: PointerEventHandler<HTMLInputElement>;
  readonly onBlur: FocusEventHandler<HTMLInputElement>;
  /** Given while Arden works in this chat: the stop button shows. */
  readonly onStop?: (() => void) | undefined;
}): ReactElement {
  return (
    <form
      className="notch-reply"
      data-live={onStop === undefined ? undefined : ""}
      data-failed={failed === undefined ? undefined : ""}
      onSubmit={(event) => {
        event.preventDefault();
        onSend();
      }}
    >
      <Input
        ref={ref}
        appearance="contained"
        aria-label={label}
        aria-invalid={failed === undefined ? undefined : true}
        placeholder={placeholder}
        value={value}
        disabled={disabled}
        autoComplete="off"
        onChange={onChange}
        onPointerDown={onPointerDown}
        onBlur={onBlur}
      />
      {onStop !== undefined && (
        <button
          type="button"
          className="notch-round notch-reply__stop"
          aria-label="Stop"
          onClick={onStop}
        >
          <Stop size={ICON.LG} />
        </button>
      )}
      {failed !== undefined && <span className="sr-only">{failed}</span>}
    </form>
  );
}

/** The list the notch opens with when nothing runs: one row per place. */
export function NotchRows({
  label,
  children
}: {
  readonly label: string;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <EdgeScroll className="notch-rows" role="list" aria-label={label}>
      {children}
    </EdgeScroll>
  );
}

/** A place in the list: its mark and its name. The whole row is the button. */
export function NotchRow({
  mark,
  name,
  disabled = false,
  onOpen
}: {
  readonly mark: ReactNode;
  readonly name: string;
  readonly disabled?: boolean;
  readonly onOpen: () => void;
}): ReactElement {
  return (
    <div role="listitem" data-notch-step="">
      <button type="button" className="notch-row" disabled={disabled} onClick={onOpen}>
        {mark}
        <span className="notch-row__name">{name}</span>
      </button>
    </div>
  );
}

/** A question's choices, as rows. */
export function NotchChoices({
  label,
  failed,
  children
}: {
  readonly label: string;
  /** The answer did not go through: the rows shake once. The words are for a screen reader. */
  readonly failed?: string | undefined;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <EdgeScroll
      className="notch-choices"
      role="group"
      aria-label={label}
      data-failed={failed === undefined ? undefined : ""}
    >
      {children}
      {failed !== undefined && <span className="sr-only">{failed}</span>}
    </EdgeScroll>
  );
}

/** One choice. Picked, its detail gives way to a check. */
export function NotchChoice({
  label,
  detail,
  picked,
  disabled = false,
  onPick
}: {
  readonly label: string;
  readonly detail?: string | undefined;
  readonly picked: boolean;
  readonly disabled?: boolean;
  readonly onPick: () => void;
}): ReactElement {
  return (
    <button
      type="button"
      className="notch-choice"
      aria-pressed={picked}
      disabled={disabled}
      onClick={onPick}
    >
      <span className="notch-choice__label">{label}</span>
      {picked ? (
        <svg className="notch-choice__check" viewBox="0 0 24 24" aria-hidden>
          <path d={TICK_PATH} />
        </svg>
      ) : (
        detail !== undefined && <small>{detail}</small>
      )}
    </button>
  );
}

/** The card's last line: its round buttons, at the end. */
export function NotchFoot({
  failed,
  children
}: {
  /** The decision did not go through: the buttons shake once. The words are for a screen reader. */
  readonly failed?: string | undefined;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <div className="notch-foot" data-failed={failed === undefined ? undefined : ""}>
      {children}
      {failed !== undefined && <span className="sr-only">{failed}</span>}
    </div>
  );
}

/** A round glyph button with no words: deny (a cross) or send (an arrow up). `label` names it. */
export function NotchRound({
  kind,
  label,
  disabled = false,
  onPress
}: {
  readonly kind: "deny" | "send";
  readonly label: string;
  readonly disabled?: boolean;
  readonly onPress: () => void;
}): ReactElement {
  return (
    <button
      type="button"
      className="notch-round"
      data-kind={kind}
      aria-label={label}
      disabled={disabled}
      onClick={onPress}
    >
      {kind === "deny" ? <X size={ICON.XL} /> : <ArrowUp size={ICON.XL} />}
    </button>
  );
}
