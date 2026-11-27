import { createElement, type ComponentType, type ReactElement } from "react";
import { LOAD_PHASE } from "@/lib/data/loadView";

type PreparedRouteState =
  | typeof LOAD_PHASE.loading
  | typeof LOAD_PHASE.failed
  | typeof LOAD_PHASE.ready;

export interface PreparedRoute {
  readonly ready: boolean;
  readonly state: PreparedRouteState;
  readonly label: string;
  prepare(): Promise<void>;
  subscribe(listener: () => void): () => void;
  Component(): ReactElement;
}

export function createPreparedRoute(
  load: () => Promise<ComponentType>,
  label = "Loading page…"
): PreparedRoute {
  let component: ComponentType | undefined;
  let pending: Promise<void> | undefined;
  let failed = false;
  const listeners = new Set<() => void>();
  const publish = () => {
    for (const listener of listeners) listener();
  };
  return {
    get ready(): boolean {
      return component !== undefined;
    },
    get state(): PreparedRouteState {
      if (component) return "ready";
      return failed ? "failed" : "loading";
    },
    label,
    prepare(): Promise<void> {
      pending ??= load()
        .then((loaded) => {
          component = loaded;
          failed = false;
          publish();
        })
        .catch((error: unknown) => {
          pending = undefined;
          failed = true;
          publish();
          throw error;
        });
      return pending;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    Component(): ReactElement {
      if (!component) throw new Error("Route rendered before its module was ready");
      return createElement(component);
    }
  };
}
