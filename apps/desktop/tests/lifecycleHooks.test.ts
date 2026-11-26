import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

function harness<Props extends object>(use: (props: Props) => void) {
  function Harness(props: Props) {
    use(props);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  return {
    render: (props: Props) =>
      act(async () => {
        root.render(createElement(Harness, props));
      }),
    unmount: () => act(async () => root.unmount())
  };
}

interface FocusProbe {
  readonly when: boolean;
  readonly label: string;
  readonly restart: number;
  readonly seen: string[];
}

test("useFocusWhen focuses on turning true or on a restart key, and releases on false and unmount", async () => {
  const { useFocusWhen } = await import("@/lib/react/useFocusWhen");
  const { render, unmount } = harness((props: FocusProbe) =>
    useFocusWhen(
      props.when,
      () => {
        props.seen.push(`focus ${props.label}`);
        return () => props.seen.push(`release ${props.label}`);
      },
      { restartOn: [props.restart] }
    )
  );
  const seen: string[] = [];
  await render({ when: false, label: "a", restart: 0, seen });
  expect(seen).toEqual([]);
  await render({ when: true, label: "b", restart: 0, seen });
  await render({ when: true, label: "c", restart: 0, seen });
  expect(seen).toEqual(["focus b"]);
  await render({ when: true, label: "d", restart: 1, seen });
  expect(seen).toEqual(["focus b", "release b", "focus d"]);
  await render({ when: false, label: "e", restart: 1, seen });
  expect(seen).toEqual(["focus b", "release b", "focus d", "release d"]);
  await render({ when: true, label: "f", restart: 1, seen });
  await unmount();
  expect(seen.slice(-2)).toEqual(["focus f", "release f"]);
});

test("useSubscription resubscribes on its deps only, and useOnMount runs once", async () => {
  const { useSubscription } = await import("@/lib/react/useSubscription");
  const { useOnMount } = await import("@/lib/react/useOnMount");
  const seen: string[] = [];
  const { render, unmount } = harness((props: { source: number; label: string }) => {
    useSubscription(() => {
      seen.push(`on ${props.source}`);
      return () => seen.push(`off ${props.source}`);
    }, [props.source]);
    useOnMount(() => {
      seen.push(`mount ${props.label}`);
      return () => seen.push(`unmount ${props.label}`);
    });
  });
  await render({ source: 1, label: "a" });
  await render({ source: 1, label: "b" });
  await render({ source: 2, label: "c" });
  await unmount();
  expect(seen).toEqual(["on 1", "mount a", "off 1", "on 2", "off 2", "unmount a"]);
});
