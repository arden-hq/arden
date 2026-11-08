import { spaceDecoders } from "@arden-hq/protocol/spaces";
import { runDecoders, type HomeLetterResponse } from "@arden-hq/protocol/runs";
import { sessionDecoders } from "@arden-hq/protocol/sessions";
import { SESSION_FIRST_PAGE_SIZE } from "@/api/sessions";
import { readStored, writeStored } from "@/lib/data/storage";
import { getState, useStore } from "@/stores";

const KEYS = {
  sessions: "arden.boot.sessions.v1",
  overview: "arden.boot.spacesOverview.v2",
  letter: "arden.boot.homeLetter.v1"
} as const;
const WRITE_DELAY_MS = 1_000;

export function paintBootCache(): { letter: HomeLetterResponse | undefined } {
  const state = getState();
  const sessions = readStored(KEYS.sessions, sessionDecoders.listResponse);
  if (sessions && state.sessions.length === 0) state.setSessions([...sessions.sessions]);
  const overview = readStored(KEYS.overview, spaceDecoders.overview);
  if (overview && !state.spaces.overview) state.spacesOverviewLoaded(overview);
  return { letter: readStored(KEYS.letter, runDecoders.homeLetter) };
}

export function persistBootCache(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const unsubscribe = useStore.subscribe((next, previous) => {
    if (next.sessions === previous.sessions && next.spaces.overview === previous.spaces.overview)
      return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      const state = getState();
      write(KEYS.sessions, {
        sessions: state.sessions.slice(0, SESSION_FIRST_PAGE_SIZE),
        next_cursor: null
      });
      if (state.spaces.overview) write(KEYS.overview, state.spaces.overview);
    }, WRITE_DELAY_MS);
  });
  return () => {
    clearTimeout(timer);
    unsubscribe();
  };
}

export function persistBootLetter(letter: HomeLetterResponse): void {
  write(KEYS.letter, letter);
}

function write(key: string, value: unknown): void {
  writeStored(key, value);
}
