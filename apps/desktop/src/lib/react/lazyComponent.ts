import { createElement, lazy, useState, type ComponentType, type ReactElement } from "react";

export interface LazyComponent<P extends object> {
  (props: P): ReactElement;
  prefetch(): Promise<void>;
}

/** The one way to split a component into its own chunk. A failed fetch is not
 *  kept: the boundary's Retry mounts the component again and fetches again,
 *  where a bare `React.lazy` would replay the same rejection until reload. */
export function lazyComponent<P extends object>(
  load: () => Promise<ComponentType<P>>
): LazyComponent<P> {
  let fetched: Promise<{ default: ComponentType<P> }> | undefined;
  let loaded: ComponentType<P> | undefined;
  const fetchModule = (): Promise<{ default: ComponentType<P> }> =>
    (fetched ??= load().then(
      (component) => {
        loaded = component;
        return { default: component };
      },
      (error: unknown) => {
        fetched = undefined;
        suspending = lazy(fetchModule);
        throw error;
      }
    ));
  let suspending = lazy(fetchModule);

  function Component(props: P): ReactElement {
    const [ready] = useState(() => loaded);
    return createElement(ready ?? suspending, props);
  }
  return Object.assign(Component, {
    prefetch: (): Promise<void> => fetchModule().then(() => undefined)
  });
}
