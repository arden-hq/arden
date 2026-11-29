import {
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
import { NOTCH_TILE } from "./notchGeometry";
import { useAfterLayout } from "@/lib/react/observeLayout";

const HOME_SIZE = { tab: 18, row: 28 } as const;
const FOLLOW_NEW_MESSAGE_WITHIN_PX = 32;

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

export function NotchSignal({
  kind,
  label
}: {
  readonly kind: NotchSignalKind;
  readonly label: string;
}): ReactElement {
  if (kind === NOTCH_SIGNAL_KIND.asks) return <StatusMark kind="dot" tone="warn" label={label} />;
  return (
    <svg className="notch-glyph" viewBox="0 0 24 24" role="img" aria-label={label}>
      <path d="M12 5v8.5M12 18.6v.4" />
    </svg>
  );
}

const NOTCH_SIGNAL_KIND = { asks: "asks", failed: "failed" } as const;
type NotchSignalKind = (typeof NOTCH_SIGNAL_KIND)[keyof typeof NOTCH_SIGNAL_KIND];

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
  readonly kind: NotchLineKind;
  readonly text: string;
}

const NOTCH_LINE_KIND = { me: "me", arden: "arden", note: "note" } as const;
type NotchLineKind = (typeof NOTCH_LINE_KIND)[keyof typeof NOTCH_LINE_KIND];

export function NotchTalk({ lines }: { readonly lines: readonly NotchLine[] }): ReactElement {
  const scroller = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const mounted = useRef(false);
  const [first] = useState(() => new Set(lines.map((line) => line.key)));
  const last = lines.at(-1);
  const lastKey = last?.key;
  const mine = last?.kind === NOTCH_LINE_KIND.me;
  useAfterLayout(() => {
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
        atEnd.current =
          box.scrollHeight - box.scrollTop - box.clientHeight < FOLLOW_NEW_MESSAGE_WITHIN_PX;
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

export function NotchChoices({
  label,
  failed,
  children
}: {
  readonly label: string;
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

export function NotchFoot({
  failed,
  children
}: {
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

export function NotchRound({
  kind,
  label,
  disabled = false,
  onPress
}: {
  readonly kind: NotchRoundKind;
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
      {kind === NOTCH_ROUND_KIND.deny ? <X size={ICON.XL} /> : <ArrowUp size={ICON.XL} />}
    </button>
  );
}

const NOTCH_ROUND_KIND = { deny: "deny", send: "send" } as const;
type NotchRoundKind = (typeof NOTCH_ROUND_KIND)[keyof typeof NOTCH_ROUND_KIND];
