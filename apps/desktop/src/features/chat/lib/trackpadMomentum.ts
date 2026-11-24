const PAIRS = 5;

export const MOMENTUM_SAMPLE_SIZE = PAIRS * 2;

export function isMomentumTail(deltas: readonly number[]): boolean {
  if (deltas.length < MOMENTUM_SAMPLE_SIZE) return false;
  const recent = deltas.slice(-MOMENTUM_SAMPLE_SIZE);
  const sums = Array.from({ length: PAIRS }, (_, index) => {
    const first = recent[index * 2] ?? 0;
    const second = recent[index * 2 + 1] ?? 0;
    return first + second;
  });
  if (sums.some((sum) => sum <= 0)) return false;
  const ratios = sums.slice(1).map((sum, index) => sum / (sums[index] ?? sum));
  return (
    ratios.every((ratio) => ratio >= 0.7 && ratio < 1) &&
    Math.max(...ratios) - Math.min(...ratios) < 0.12
  );
}
