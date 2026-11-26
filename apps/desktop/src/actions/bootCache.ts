import { spaceDecoders } from "@arden-hq/protocol/spaces";
import { sessionDecoders } from "@arden-hq/protocol/sessions";
import { SESSION_FIRST_PAGE_SIZE } from "@/api/sessions";
import { readStored, writeStored } from "@/lib/data/storage";
import { after, type Cancel } from "@/lib/dom/schedule";
import { getState, useStore } from "@/stores";

const SESSIONS_KEY = "arden.boot.sessions.v1";
const OVERVIEW_KEY = "arden.boot.spacesOverview.v2";
const WRITE_DELAY_MS = 1_000;

export function paintBootCache(): void {
  const state = getState();
  const sessions = readStored(SESSIONS_KEY, sessionDecoders.listResponse);
  if (sessions && state.sessions.length === 0) state.setSessions([...sessions.sessions]);
  const overview = readStored(OVERVIEW_KEY, spaceDecoders.overview);
  if (overview && !state.spaces.overview) state.spacesOverviewLoaded(overview);
}

export function persistBootCache(): () => void {
  let cancelWrite: Cancel | undefined;
  const unsubscribe = useStore.subscribe((next, previous) => {
    if (next.sessions === previous.sessions && next.spaces.overview === previous.spaces.overview)
      return;
    cancelWrite?.();
    cancelWrite = after(WRITE_DELAY_MS, () => {
      const state = getState();
      write(SESSIONS_KEY, {
        sessions: state.sessions.slice(0, SESSION_FIRST_PAGE_SIZE),
        next_cursor: null
      });
      if (state.spaces.overview) write(OVERVIEW_KEY, state.spaces.overview);
    });
  });
  return () => {
    cancelWrite?.();
    unsubscribe();
  };
}

function write(key: string, value: unknown): void {
  writeStored(key, value);
}
