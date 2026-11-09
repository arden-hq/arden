import type { Stage } from "../builder/stage";
import { agents } from "./agents";
import { auto } from "./auto";
import { hand } from "./hand";
import { home } from "./home";
import { refs } from "./refs";
import { restart } from "./restart";
import { space } from "./space";
import { thread } from "./thread";

export interface Scene {
  readonly name: string;
  readonly at: string;
  readonly play: (stage: Stage) => Promise<void>;
}

export const SCENES: readonly Scene[] = [
  { name: "space", at: "2026-10-04T08:20:00.000Z", play: space },
  { name: "hand", at: "2026-10-04T16:40:00.000Z", play: hand },
  { name: "restart", at: "2026-10-04T11:20:00.000Z", play: restart },
  { name: "home", at: "2026-10-04T09:30:00.000Z", play: home },
  { name: "refs", at: "2026-10-04T12:10:00.000Z", play: refs },
  { name: "thread", at: "2026-10-04T13:05:00.000Z", play: thread },
  { name: "auto", at: "2026-10-04T08:00:05.000Z", play: auto },
  { name: "agents", at: "2026-10-04T14:30:00.000Z", play: agents }
];
