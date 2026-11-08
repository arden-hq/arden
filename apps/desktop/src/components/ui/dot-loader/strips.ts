import drip16 from "./drip-16.png";
import drip20 from "./drip-20.png";
import click16 from "./click-16.png";
import click20 from "./click-20.png";
import wave16 from "./wave-16.png";
import wave20 from "./wave-20.png";
import relay16 from "./relay-16.png";
import relay20 from "./relay-20.png";
import fill16 from "./fill-16.png";
import fill20 from "./fill-20.png";
import tighten16 from "./tighten-16.png";
import tighten20 from "./tighten-20.png";
import flicker16 from "./flicker-16.png";
import flicker20 from "./flicker-20.png";
import breathe16 from "./breathe-16.png";
import breathe20 from "./breathe-20.png";
import unread16 from "./unread-16.png";
import unread20 from "./unread-20.png";
import queue16 from "./queue-16.png";
import queue20 from "./queue-20.png";

export const DOT_LOADER_STRIPS = {
  drip: { frames: 108, durationMs: 3600, rest: 65, urls: { 16: drip16, 20: drip20 } },
  click: { frames: 33, durationMs: 1100, rest: 26, urls: { 16: click16, 20: click20 } },
  wave: { frames: 144, durationMs: 2400, rest: 0, urls: { 16: wave16, 20: wave20 } },
  relay: { frames: 72, durationMs: 2400, rest: 0, urls: { 16: relay16, 20: relay20 } },
  fill: { frames: 156, durationMs: 2600, rest: 62, urls: { 16: fill16, 20: fill20 } },
  tighten: { frames: 90, durationMs: 3000, rest: 0, urls: { 16: tighten16, 20: tighten20 } },
  flicker: { frames: 144, durationMs: 2400, rest: 58, urls: { 16: flicker16, 20: flicker20 } },
  breathe: { frames: 120, durationMs: 4000, rest: 0, urls: { 16: breathe16, 20: breathe20 } },
  unread: { frames: 120, durationMs: 2000, rest: 84, urls: { 16: unread16, 20: unread20 } },
  queue: { frames: 96, durationMs: 1600, rest: 0, urls: { 16: queue16, 20: queue20 } }
} as const;
