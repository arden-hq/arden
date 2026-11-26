export function StepsRing({ done, total }: { done: number; total: number }): React.JSX.Element {
  const circumference = 2 * Math.PI * 5.5;
  const fraction = total > 0 ? done / total : 0;
  return (
    <svg
      className="steps-ring"
      viewBox="0 0 14 14"
      aria-hidden
      data-all={total > 0 && done === total ? "" : undefined}
    >
      <circle className="steps-ring__track" cx="7" cy="7" r="5.5" />
      <circle
        className="steps-ring__arc"
        cx="7"
        cy="7"
        r="5.5"
        strokeDasharray={`${(fraction * circumference).toFixed(2)} ${circumference.toFixed(2)}`}
      />
    </svg>
  );
}
