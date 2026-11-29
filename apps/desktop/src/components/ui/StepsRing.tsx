export function StepsRing({ done, total }: { done: number; total: number }): React.JSX.Element {
  const circumference = 2 * Math.PI * 5.5;
  const fraction = total > 0 ? done / total : 0;
  const all = total > 0 && done === total;
  return (
    <svg
      className="steps-ring size-3.5 flex-none fill-none [&_circle]:[stroke-width:1.75]"
      viewBox="0 0 14 14"
      aria-hidden
      data-all={all ? "" : undefined}
    >
      <circle className="stroke-line-strong opacity-70" cx="7" cy="7" r="5.5" />
      <circle
        className={`steps-ring__arc [stroke-linecap:round] -rotate-90 origin-center ${
          all ? "stroke-ok" : "stroke-ink-soft"
        }`}
        cx="7"
        cy="7"
        r="5.5"
        strokeDasharray={`${(fraction * circumference).toFixed(2)} ${circumference.toFixed(2)}`}
      />
    </svg>
  );
}
