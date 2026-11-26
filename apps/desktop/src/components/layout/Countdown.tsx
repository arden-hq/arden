import "./countdown.css";

export function Countdown({ at, ms }: { at: number; ms: number }): React.JSX.Element {
  return (
    <div className="countdown" aria-hidden="true">
      <i key={at} style={{ animationDuration: `${ms}ms` }} />
    </div>
  );
}
