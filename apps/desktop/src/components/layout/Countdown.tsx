export function Countdown({ at, ms }: { at: number; ms: number }): React.JSX.Element {
  return (
    <div className="countdown h-0.5 rounded-hair overflow-hidden bg-line" aria-hidden="true">
      <i
        key={at}
        className="block h-full bg-accent origin-left [animation:countdown-drain_linear_forwards] motion-reduce:animate-none"
        style={{ animationDuration: `${ms}ms` }}
      />
    </div>
  );
}
