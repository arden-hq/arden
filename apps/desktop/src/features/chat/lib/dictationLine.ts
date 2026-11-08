const FLOOR = 0.006;
const FULL = 0.16;
const LINE_STEP_MS = 90;
const KEEP = 400;
const ATTACK_MS = 35;
const RELEASE_MS = 140;

export function rmsOf(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  return Math.sqrt(sum / samples.length);
}

function levelOf(rms: number): number {
  return Math.min(1, Math.max(0, (rms - FLOOR) / (FULL - FLOOR))) ** 0.6;
}

function follow(current: number, target: number, dtMs: number): number {
  const tau = target > current ? ATTACK_MS : RELEASE_MS;
  return current + (target - current) * (1 - Math.exp(-dtMs / tau));
}

export class DictationLine {
  readonly bars: number[] = [];
  live = 0;
  phase = 0;
  private sum = 0;
  private spent = 0;

  feed(rms: number, dtMs: number): void {
    const level = levelOf(rms);
    this.live = follow(this.live, level, dtMs);
    this.sum += level * dtMs;
    this.spent += dtMs;
    this.phase += dtMs / LINE_STEP_MS;
    while (this.phase >= 1) {
      this.bars.push(this.spent > 0 ? this.sum / this.spent : this.live);
      this.sum = 0;
      this.spent = 0;
      this.phase -= 1;
    }
    if (this.bars.length > KEEP) this.bars.splice(0, this.bars.length - KEEP);
  }
}
